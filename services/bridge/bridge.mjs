// Penghubung antara Task di gateway dan agent asli di Paseo. Jalan di server sebagai user agent.
// Secret dan isi percakapan tidak ditulis ke log; log hanya berisi ID dan status.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorktrees } from './worktree.mjs';

const base = process.env.WS_URL ?? 'http://127.0.0.1:4100';
const token = process.env.WORKER_TOKEN;
if (!token) throw new Error('WORKER_TOKEN wajib diisi');
const root = process.env.AGENT_WORKSPACE ?? join(homedir(), 'workspace');
const stateFile = process.env.BRIDGE_STATE ?? join(homedir(), '.local/state/workspace-bridge.json');
const max = Number(process.env.MAX_AGENTS ?? 1);
const tick = Number(process.env.TICK_MS ?? 3000);
// Perintah cek login tiap harness. BRIDGE_AGENTS dipakai tes untuk menggantinya.
const HARNESS = process.env.BRIDGE_AGENTS ? JSON.parse(process.env.BRIDGE_AGENTS) : {
  claude: ['claude', 'auth', 'status'], codex: ['codex', 'login', 'status'], antigravity: ['agy', 'models'],
};
// Mode izin Paseo per harness. Antigravity bawaannya full-access: semua izin diterima otomatis, jadi agent tidak pernah
// bertanya. accept-edits menerima ubahan file otomatis tapi tetap bertanya sebelum menjalankan perintah, seperti claude dan codex.
// BRIDGE_MODES (JSON) menimpa ini, misalnya {"antigravity":"default"}. Harness yang tidak disebut memakai bawaan Paseo.
const MODES = { antigravity: 'accept-edits', ...(process.env.BRIDGE_MODES ? JSON.parse(process.env.BRIDGE_MODES) : {}) };
const CONTRACT = `

---
Aturan hasil untuk task dari Workspace:
- Kerjakan sampai selesai dan ikuti AGENTS.md di folder kerja.
- Kalau butuh keputusan Mike, berhenti dan tulis satu baris terakhir persis: TANYA_MIKE: <pertanyaannya>
- Kalau gagal, tulis satu baris terakhir persis: GAGAL: <alasannya>
- Kalau selesai, tutup dengan ringkasan singkat: hasil, bukti tes, dan yang belum diuji.`;
// Task dengan review bekerja di branch sendiri. Ini mencegah agent pindah branch atau mendorong sendiri.
const reviewNote = (branch) => `

---
Task ini direview Mike sebelum masuk branch utama. Folder kerjamu sudah berada di branch ${branch}.
- Jangan pindah branch, jangan merge ke branch utama, dan jangan push.
- Boleh commit sendiri. Perubahan yang belum di-commit akan di-commit otomatis saat kamu selesai.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const note = (id, text) => console.log(`${id.slice(0, 8)} ${text}`);
const run = (cmd, args, timeout = 60_000, cwd) => new Promise((resolve) => {
  const child = execFile(cmd, args, { timeout, cwd, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: !err, stdout, stderr }));
  child.stdin?.end();
});
const { prepareReview, commitWork } = createWorktrees(run, root);
async function paseo(args, timeout, cwd) {
  const res = await run('paseo', [...args, '--json'], timeout, cwd);
  let data; try { data = JSON.parse(res.stdout); } catch { /* dilaporkan di bawah */ }
  if (!res.ok || data?.error) throw new Error(data?.error?.message ?? (res.stderr.trim().split('\n').at(-1) || 'Runtime tidak menjawab'));
  return data;
}
async function api(method, path, body) {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  if (res.status === 409) return null;
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

// taskId -> { agent, harness, asking?, phase }. Disimpan supaya restart tidak memulai agent kedua.
mkdirSync(join(stateFile, '..'), { recursive: true });
const jobs = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
const save = () => { writeFileSync(`${stateFile}.tmp`, JSON.stringify(jobs), { mode: 0o600 }); renameSync(`${stateFile}.tmp`, stateFile); };
// Yang selesai tetap diingat supaya percakapannya bisa dilanjutkan dari dashboard.
const drop = (id) => { if (jobs[id]) jobs[id] = { ...jobs[id], done: Date.now(), asking: null, resumed: false }; const old = Object.entries(jobs).filter(([, j]) => j.done).sort((a, b) => b[1].done - a[1].done).slice(300); for (const [k] of old) delete jobs[k]; save(); };
const live = () => Object.entries(jobs).filter(([, j]) => !j.done);

let ready = []; let checked = 0;
async function logins() {
  if (Date.now() - checked < 60_000) return;
  checked = Date.now();
  const found = await Promise.all(Object.entries(HARNESS).map(async ([name, [cmd, ...args]]) => ((await run(cmd, args, 20_000)).ok ? name : null)));
  ready = found.filter(Boolean);
}
const beat = (harness, state, task_id, last_output = '') => api('POST', '/worker/heartbeat', { id: harness, harness, state, task_id: task_id ?? null, last_output: last_output.slice(-2000) });

async function lastText(agent) {
  const { items } = await paseo(['logs', agent, '--filter', 'text', '--tail', '30']);
  let text = '';
  for (const i of items ?? []) if (i.type === 'user_message') text = ''; else if (i.type === 'assistant_message') text += (text ? '\n' : '') + i.text;
  return text.trim();
}
const report = async (id, body) => { await api('POST', `/tasks/${id}/report`, body); note(id, body.status); };

// Paseo hanya memberi nama tool untuk izin yang menunggu ("Bash", deskripsi "-"). Perintahnya ada di tool call yang masih
// berjalan di log agent. Teks ini ikut tersimpan di task dan activity, jadi pola secret umum disamarkan dan isi file tidak ditampilkan.
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
const mask = (s) => s
  .replace(/(bearer\s+)\S+/gi, '$1***')
  .replace(/\b((?:[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|KEY))\s*[=:]\s*)\S+/gi, '$1***')
  .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '***');
function describe(call) {
  const d = call.detail ?? {};
  const what = d.command ?? d.filePath ?? d.path ?? d.url ?? d.pattern ?? '';
  return what ? `${call.name}: ${clip(mask(String(what)), 300)}` : call.name;
}
async function pendingActions(agent) {
  const names = (await paseo(['permit', 'ls'])).filter((p) => p.agentId === agent).map((p) => p.name);
  const calls = await paseo(['logs', agent, '--filter', 'tools', '--tail', '10'])
    .then((r) => (r.items ?? []).filter((i) => i.type === 'tool_call' && i.status === 'running'), () => []);
  const lines = calls.length ? calls.map(describe) : names.filter(Boolean);
  return lines.length ? lines : ['tindakan di server'];
}

async function begin(task, memory) {
  const known = jobs[task.id];
  try {
    if (known?.agent && task.answer) {
      const answer = task.answer.trim();
      if (known.asking === 'izin') {
        const yes = /^(lanjut|ya|izinkan|ok|oke|boleh)\b/i.test(answer);
        await paseo(yes ? ['permit', 'allow', known.agent, '--all'] : ['permit', 'deny', known.agent, '--all', '--message', answer]);
      } else await paseo(['send', known.agent, '--no-wait', '--prompt', `${known.done ? 'Lanjutan dari Mike' : 'Jawaban Mike'}: ${answer}${CONTRACT}`]);
      jobs[task.id] = { ...known, asking: null, done: undefined, since: Date.now() }; save();
      return note(task.id, 'jawaban dikirim');
    }
    const harness = task.agent ?? ready[0];
    const name = /^[a-z0-9][a-z0-9-]{0,59}$/.test(task.project ?? '') ? task.project : null;
    const review = task.review ? await prepareReview(task, name) : null;
    const cwd = review?.worktree ?? (name ? join(root, 'projects', name) : root);
    mkdirSync(cwd, { recursive: true });
    const made = await paseo(['run', '--provider', process.env.BRIDGE_PROVIDER ?? harness, ...(MODES[harness] ? ['--mode', MODES[harness]] : []), '--no-wait', '--title', task.title.slice(0, 80), '--label', `task=${task.id}`, '--cwd', cwd, `${task.title}\n\n${task.body}${memory ? `\n\n---\n${memory}` : ''}${CONTRACT}${review ? reviewNote(review.branch) : ''}`], 120_000, cwd);
    jobs[task.id] = { agent: made.agentId, harness, since: Date.now(), ...(review && { worktree: review.worktree }) }; save();
    note(task.id, `mulai ${harness}`);
  } catch (err) {
    drop(task.id);
    await report(task.id, { status: 'failed', error: `Agent tidak bisa dimulai: ${err.message}`.slice(0, 5000) });
  }
}

async function follow(id, job) {
  const task = await api('GET', `/tasks/${id}`);
  if (!task || task.status === 'cancelled') {
    await paseo(['stop', job.agent]).catch(() => undefined);
    drop(id); note(id, 'dihentikan'); return beat(job.harness, 'idle');
  }
  if (['completed', 'failed'].includes(task.status)) { drop(id); return; }
  if (task.status !== 'running') return beat(job.harness, 'blocked', id, task.question ?? '');
  const info = await paseo(['inspect', job.agent]);
  if (info.PendingPermissions?.length) {
    const question = `Agent minta izin:\n${(await pendingActions(job.agent)).map((l) => `- ${l}`).join('\n')}\n\nBoleh?`;
    jobs[id] = { ...job, asking: 'izin' }; save();
    await report(id, { status: 'blocked', question }); return beat(job.harness, 'blocked', id, question);
  }
  const text = await lastText(job.agent).catch(() => '');
  if (['running', 'initializing'].includes(info.Status)) return beat(job.harness, 'working', id, text);
  if (info.Status === 'closed' || !text) {
    // Runtime restart di tengah giliran, atau giliran baru saja dikirim. Coba lanjutkan satu kali.
    if (Date.now() - job.since < 15_000) return beat(job.harness, 'working', id, text);
    if (job.resumed) { drop(id); return report(id, { status: 'failed', error: info.LastError ?? 'Agent berhenti tanpa hasil.' }); }
    jobs[id] = { ...job, resumed: true, since: Date.now() }; save();
    await paseo(['send', job.agent, '--no-wait', '--prompt', `Sesi sempat terputus. Cek yang sudah selesai, lalu lanjutkan.${CONTRACT}`]);
    return note(id, 'dilanjutkan');
  }
  const last = text.split('\n').filter((l) => l.trim()).at(-1).trim().replace(/^[*_`]+/, '');
  const mark = /^(TANYA_MIKE|GAGAL):[*_`]*\s*(.+)$/.exec(last);
  if (mark?.[1] === 'TANYA_MIKE') {
    jobs[id] = { ...job, asking: 'jawaban' }; save();
    await report(id, { status: 'blocked', question: text.replace(/[*_`]*TANYA_MIKE:[*_`]*\s*/, '').slice(-5000) });
    return beat(job.harness, 'blocked', id, text);
  }
  if (!mark && job.worktree) {
    try { await commitWork(id, job); } catch (err) { drop(id); return report(id, { status: 'failed', error: `Perubahan tidak bisa disiapkan untuk review: ${err.message}`.slice(0, 5000) }); }
  }
  drop(id);
  await report(id, mark ? { status: 'failed', error: mark[2].slice(0, 5000) } : { status: 'completed', result: text.slice(-50_000), agent: job.harness });
  if (info.Status === 'error') note(id, 'runtime melaporkan error');
  return beat(job.harness, 'idle', null, text);
}

// Pemakaian token dikirim lewat proses terpisah, supaya membaca log besar tidak menahan task yang sedang jalan.
// Token dan alamat gateway diwarisi dari environment bridge. USAGE_EVERY_MS=0 mematikannya.
const usageEvery = Number(process.env.USAGE_EVERY_MS ?? 15 * 60_000);
let usageOk = true;
async function sendUsage() {
  const res = await run(process.execPath, [fileURLToPath(new URL('./usage.mjs', import.meta.url))], 120_000);
  // Dicatat hanya saat keadaannya berubah, supaya log tidak penuh pesan yang sama.
  if (res.ok !== usageOk) console.log(res.ok ? 'usage terkirim lagi' : `usage gagal dikirim: ${res.stderr.trim().split('\n').at(-1)?.slice(0, 200)}`);
  usageOk = res.ok;
}
if (usageEvery > 0) { setTimeout(sendUsage, 20_000).unref(); setInterval(sendUsage, usageEvery).unref(); }

let stopping = false;
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { stopping = true; });
console.log(`bridge siap, maksimal ${max} agent`);
while (!stopping) {
  try {
    await logins();
    for (const [id, job] of live()) await follow(id, job).catch((err) => note(id, `tertunda: ${err.message}`));
    const busy = new Set(live().map(([, j]) => j.harness));
    for (const name of Object.keys(HARNESS)) if (!busy.has(name)) await beat(name, 'idle', null, ready.includes(name) ? '' : 'Belum login. Buka Terminal, lalu login sekali.');
    // Task yang menunggu jawaban tidak memakai CPU, jadi tidak dihitung.
    const active = live().filter(([, j]) => !j.asking).length;
    if (ready.length) {
      const { task, memory } = await api('POST', '/worker/claim', { agents: ready, resume_only: active >= max });
      if (task) { await begin(task, memory); continue; }
    }
  } catch (err) { console.error(err.message); }
  await sleep(tick);
}
