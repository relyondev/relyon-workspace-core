#!/usr/bin/env node
// Secrets go from the gateway straight to a process or file, never through the model's chat.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';

const HELP = `ws secret run  --project <p> --reason "..." [--name A,B] -- <perintah>   jalankan dengan env
ws secret run  --request <id> -- <perintah>                               pakai izin yang sudah ada
ws secret pull --project <p> --reason "..." [--name A,B] --out .env        tulis ke file (izin 600)
ws secret push --project <p> --reason "..." --from .env                    usulkan isi file ke Secrets
ws tool run <nama> -- <argumen>        jalankan tool dari Library
ws library collect                    salin skill dari semua harness ke Library
ws library link                       pasang skill Library ke semua harness
ws usage push                         kirim rangkuman token Claude dan Codex mesin ini (token peran Worker)
ws usage show                         lihat rangkumannya tanpa mengirim
Env: WS_URL (default http://localhost:4100), WS_TOKEN, AGENT_WORKSPACE (default ~/workspace), USAGE_MACHINE (default nama host)`;
const die = (m) => { console.error(m); process.exit(1); };
const cut = process.argv.indexOf('--', 2);
const afterDashes = cut < 0 ? [] : process.argv.slice(cut + 1);
let args;
try {
  args = parseArgs({ args: process.argv.slice(2, cut < 0 ? undefined : cut), allowPositionals: true, options: { project: { type: 'string' }, reason: { type: 'string' }, name: { type: 'string' }, request: { type: 'string' }, out: { type: 'string' }, from: { type: 'string' } } });
} catch { die(HELP); }
const [group, action, target] = args.positionals; const o = args.values;
const library = join(process.env.AGENT_WORKSPACE ?? join(homedir(), 'workspace'), 'library');
const HOMES = { 'Claude Code': '.claude/skills', Codex: '.agents/skills', Antigravity: '.gemini/config/skills' };
const OLD = { 'Codex (lama)': '.codex/skills', 'Antigravity CLI': '.gemini/antigravity-cli/skills' };
const dirs = (at) => (existsSync(at) ? readdirSync(at).filter((n) => !n.startsWith('.')) : []);

if (group === 'library') {
  if (!existsSync(library)) die(`Library tidak ditemukan di ${library}`);
  const shared = join(library, 'skills');
  if (action === 'collect') {
    for (const [harness, home] of Object.entries({ ...HOMES, ...OLD })) for (const name of dirs(join(homedir(), home))) {
      const from = join(homedir(), home, name);
      if (lstatSync(from).isSymbolicLink() || !existsSync(join(from, 'SKILL.md'))) continue;
      const to = join(shared, name);
      if (existsSync(to)) { const same = readFileSync(join(from, 'SKILL.md'), 'utf8') === readFileSync(join(to, 'SKILL.md'), 'utf8'); if (!same) console.log(`beda isi, dilewati: ${name} (${harness})`); continue; }
      cpSync(from, to, { recursive: true });
      console.log(`disalin: ${name} (${harness})`);
    }
  } else if (action === 'link') {
    for (const [harness, home] of Object.entries(HOMES)) {
      const at = join(homedir(), home); let added = 0;
      mkdirSync(at, { recursive: true });
      // Remove only our own links whose skill is gone.
      for (const name of dirs(at)) { const l = join(at, name); if (lstatSync(l).isSymbolicLink() && resolve(at, readlinkSync(l)).startsWith(`${shared}/`) && !existsSync(l)) rmSync(l); }
      for (const name of dirs(shared).filter((n) => existsSync(join(shared, n, 'SKILL.md')))) {
        const l = join(at, name);
        if (!lstatSync(l, { throwIfNoEntry: false })) { symlinkSync(join(shared, name), l); added++; }
        else if (!lstatSync(l).isSymbolicLink()) console.log(`${harness} sudah punya ${name} sendiri, tidak diganti`);
      }
      console.log(`${harness}: ${added} skill baru terpasang`);
    }
  } else die(HELP);
  process.exit(0);
}
if (group === 'usage') {
  const usage = await import('../services/bridge/usage.mjs');
  if (action === 'show') console.log(JSON.stringify(usage.scan(), null, 2));
  else if (action === 'push') {
    if (!process.env.WS_TOKEN) die('WS_TOKEN belum diisi.');
    try { console.error(`${await usage.push({ base: process.env.WS_URL ?? 'http://localhost:4100', token: process.env.WS_TOKEN, machine: usage.machineName() })} hari dikirim dari ${usage.machineName()}.`); } catch (err) { die(err.message); }
  } else die(HELP);
  process.exit(0);
}
let command = afterDashes; let tool;
if (group === 'tool' && action === 'run' && /^[A-Za-z0-9][\w.-]*$/.test(target ?? '')) {
  const at = join(library, 'tools', target);
  try { tool = JSON.parse(readFileSync(join(at, 'tool.json'), 'utf8')); } catch { die(`Tool ${target} tidak ditemukan atau tool.json rusak.`); }
  command = [...tool.command.map((c) => (c.startsWith('./') ? join(at, c) : c)), ...afterDashes];
  if (!tool.secrets) launch({});
  else Object.assign(o, { project: tool.secrets.project, name: tool.secrets.names.join(','), reason: `Menjalankan tool ${target}` });
} else if (group !== 'secret' || !['run', 'pull', 'push'].includes(action)) die(HELP);

function launch(extra) {
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env: { ...process.env, WS_TOKEN: undefined, ...extra } });
  child.on('error', () => die(`Perintah tidak bisa dijalankan: ${command[0]}`));
  child.on('exit', (code, signal) => process.exit(signal ? 1 : code));
}
if (!tool || tool.secrets) {
if (!process.env.WS_TOKEN) die('WS_TOKEN belum diisi.');
if (!o.request && !(o.project && o.reason)) die('Butuh --project dan --reason.');
if (action === 'run' && !command.length) die('Tambahkan perintah setelah --');
if (action === 'pull' && !o.out) die('Butuh --out <file>.');
await secrets();
}

async function api(method, path, body) {
  const res = await fetch(`${process.env.WS_URL ?? 'http://localhost:4100'}/api/v1${path}`, { method, headers: { authorization: `Bearer ${process.env.WS_TOKEN}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).catch(() => die('Gateway tidak bisa dihubungi.'));
  const data = await res.json();
  if (!res.ok) die(data.error.message);
  return data;
}
async function answered(req) {
  if (req.status === 'pending') console.error(`Menunggu konfirmasi Mike di dashboard (${req.id})`);
  while (req.status === 'pending') { await new Promise((r) => setTimeout(r, 2000)); req = await api('GET', `/secret-requests/${req.id}`); }
  return req;
}

async function secrets() {
if (action === 'push') {
  if (!o.from) die('Butuh --from <file>.');
  const items = Object.entries(parseEnv(readFileSync(o.from, 'utf8'))).filter(([, v]) => v).map(([name, value]) => ({ name, kind: 'env', value }));
  if (!items.length) die('Tidak ada nilai di file itu.');
  const req = await answered(await api('POST', '/secret-requests', { action: 'push', project: o.project, reason: o.reason, items }));
  if (req.status !== 'saved') die(`Tidak disimpan: ${req.status}`);
  console.error(`${req.names.length} secret tersimpan di ${req.project}.`);
} else {
  const req = await answered(o.request ? await api('GET', `/secret-requests/${o.request}`) : await api('POST', '/secret-requests', { action: 'read', project: o.project, names: o.name?.split(','), reason: o.reason }));
  if (req.status !== 'approved') die(`Tidak diizinkan: ${req.status}`);
  const { items } = await api('POST', `/secret-requests/${req.id}/redeem`);
  if (action === 'run') {
    launch(Object.fromEntries(items.map((i) => [i.name, i.value])));
  } else {
    const quote = ['\'', '"', '`'];
    const lines = items.map((i) => {
      const q = quote.find((c) => !i.value.includes(c) && !(c === '"' && i.value.includes('\\')));
      return q ? `${i.name}=${q}${i.value}${q}` : die(`${i.name} tidak bisa ditulis ke file env. Pakai "ws secret run".`);
    });
    // wx: never overwrite, and never inherit looser permissions from an old file.
    try { writeFileSync(o.out, `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' }); } catch { die(`${o.out} sudah ada atau tidak bisa ditulis.`); }
    console.error(`${items.length} secret ditulis ke ${o.out}.`);
  }
}
}
