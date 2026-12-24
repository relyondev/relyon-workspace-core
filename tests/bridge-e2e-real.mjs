// Uji bridge dengan agent asli. Jalan di server sebagai user agent, terhadap gateway uji (tests/uji/up.sh), bukan produksi.
// Pakai:  node bridge-e2e-real.mjs [claude|codex|antigravity] [biasa,lanjutan,tanya,izin,batal,restart]
// Hasil: LULUS, GAGAL, atau TIDAK TERUJI (kasus belum bisa dinilai, misalnya agent tidak pernah minta izin).
import { execSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { c } from './uji/api.mjs';

const H = process.argv[2] ?? 'claude';
const only = process.argv[3]?.split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
const rec = (name, verdict, note = '') => { rows.push([name, verdict]); console.log(verdict.padEnd(13), name, String(note).replace(/\s+/g, ' ').slice(0, 170)); if (verdict === 'GAGAL') process.exitCode = 1; };
const until = async (id, pred, ms, what) => { const end = Date.now() + ms; let t; do { t = await c('GET', `/tasks/${id}`); if (pred(t)) return t; await sleep(1000); } while (Date.now() < end); throw new Error(`${what}: habis waktu, status masih ${t.status}`); };
const finished = (t) => ['completed', 'failed'].includes(t.status);
const mk = (slug, body) => c('POST', '/tasks', { title: `uji-${H}-${slug}`, body, project: 'uji', agent: H });
// Dihitung per label task=<id>, bukan per nama: judul yang sama di dua run bukan berarti agent ganda.
const agents = (taskId) => JSON.parse(execSync('paseo ls --json -g -a', { encoding: 'utf8' })).filter((a) => a.labels?.task === taskId);
const NO_TOOL = 'Jangan pakai tool apa pun. ';
const LONG = `${NO_TOOL}Tulis angka 1 sampai 400, satu angka per baris, setiap angka dengan satu kalimat penjelasan yang unik tentang angka itu. Jangan berhenti sebelum 400.`;
const kasus = async (name, fn) => { if (only && !only.includes(name)) return; try { await fn(); } catch (err) { rec(name, 'GAGAL', err.message); } };

let first;
await kasus('biasa', async () => {
  first = await until((await mk('biasa', `${NO_TOOL}Balas hanya dengan kalimat ini: Selesai tes satu.`)).id, finished, 180_000, 'biasa');
  rec('biasa: selesai tanpa terminal', first.status === 'completed' && /tes satu/i.test(first.result ?? '') ? 'LULUS' : 'GAGAL', first.error ?? first.result);
});

await kasus('lanjutan', async () => {
  if (!first) throw new Error('butuh kasus biasa lebih dulu');
  await c('POST', `/tasks/${first.id}/follow-up`, { text: `${NO_TOOL}Sekarang balas hanya dengan kalimat ini: Selesai tes dua.` });
  const t = await until(first.id, (x) => x.status === 'failed' || (x.status === 'completed' && /tes dua/i.test(x.result ?? '')), 180_000, 'lanjutan');
  const n = agents(first.id).length;
  rec('lanjutan: masuk percakapan yang sama', t.status === 'completed' && n === 1 ? 'LULUS' : 'GAGAL', `${t.error ?? t.result} | agent untuk task ini: ${n}`);
});

await kasus('tanya', async () => {
  let t = await mk('tanya', `${NO_TOOL}Tanyakan dulu ke Mike: apakah dia mau warna biru atau hijau? Jangan menebak. Untuk bertanya, berhenti dan tulis satu baris terakhir persis: TANYA_MIKE: Pakai warna biru atau hijau? Setelah ada jawaban Mike, balas hanya dengan: Warna pilihan Mike: <jawabannya>.`);
  t = await until(t.id, (x) => x.status === 'blocked' || finished(x), 180_000, 'tanya');
  rec('tanya: pertanyaan muncul', t.status === 'blocked' && /biru atau hijau/i.test(t.question ?? '') ? 'LULUS' : 'GAGAL', t.question ?? t.error ?? t.result);
  if (t.status !== 'blocked') return;
  await c('POST', `/tasks/${t.id}/respond`, { answer: 'biru' });
  t = await until(t.id, finished, 180_000, 'tanya (jawaban)');
  rec('tanya: jawaban sampai', t.status === 'completed' && /biru/i.test(t.result ?? '') ? 'LULUS' : 'GAGAL', t.error ?? t.result);
});

async function izin(slug, answer, expectFile) {
  const name = `izin ${slug}`; const file = `/tmp/uji-${H}-${slug}.txt`; rmSync(file, { force: true });
  let t = await mk(`izin-${slug}`, `Jalankan tepat satu perintah shell: echo uji > ${file}\nSetelah itu balas hanya dengan: Izin selesai. Kalau perintah itu tidak diizinkan atau gagal, balas hanya dengan: Izin ditolak.`);
  t = await until(t.id, (x) => x.status === 'blocked' || finished(x), 180_000, name);
  if (t.status !== 'blocked') return rec(`${name}: permintaan muncul`, 'TIDAK TERUJI', `agent tidak minta izin (status ${t.status}). Cek mode izin Paseo untuk harness ini`);
  // Mike harus tahu apa yang disetujui: pertanyaan wajib menyebut perintahnya, bukan cuma "minta izin".
  rec(`${name}: permintaan muncul dan menyebut perintahnya`, /minta izin/i.test(t.question ?? '') && (t.question ?? '').includes(`echo uji > ${file}`) ? 'LULUS' : 'GAGAL', JSON.stringify(t.question));
  await c('POST', `/tasks/${t.id}/respond`, { answer });
  t = await until(t.id, finished, 180_000, `${name} (jawaban)`);
  const ada = existsSync(file); rmSync(file, { force: true });
  rec(`${name}: jawaban "${answer}" dipatuhi`, t.status === 'completed' && ada === expectFile ? 'LULUS' : 'GAGAL', `file ${ada ? 'ada' : 'tidak ada'} | ${t.error ?? t.result}`);
}
await kasus('izin', async () => { await izin('a', 'Lanjut', true); await izin('b', 'Jangan lanjut', false); });

await kasus('batal', async () => {
  let t = await mk('batal', LONG);
  await until(t.id, (x) => x.status === 'running', 120_000, 'batal'); await sleep(8000);
  await c('POST', `/tasks/${t.id}/cancel`); await sleep(10_000);
  const list = agents(t.id);
  rec('batal menghentikan agent', !list.length ? 'TIDAK TERUJI' : list.every((a) => a.status !== 'running') ? 'LULUS' : 'GAGAL', `agent: ${list.map((a) => a.status).join(',') || 'tidak ada'}`);
});

await kasus('restart', async () => {
  let t = await mk('restart', LONG);
  await until(t.id, (x) => x.status === 'running', 120_000, 'restart'); await sleep(10_000);
  execSync('systemctl --user restart paseo workspace-bridge-uji');
  t = await until(t.id, finished, 300_000, 'restart (pulih)');
  rec('restart: pulih dan selesai', t.status === 'completed' ? 'LULUS' : 'GAGAL', t.error ?? `${(t.result ?? '').length} karakter`);
  const n = agents(t.id).length;
  rec('restart: tidak ada agent ganda', n === 1 ? 'LULUS' : 'GAGAL', `agent untuk task ini: ${n}`);
});

console.log(`\nRingkasan ${H}: ${['LULUS', 'GAGAL', 'TIDAK TERUJI'].map((v) => `${rows.filter((r) => r[1] === v).length} ${v.toLowerCase()}`).join(', ')}`);
