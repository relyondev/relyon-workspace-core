// Uji bridge di server memakai agent tiruan. Butuh /tmp/wsapi.mjs (helper login pemilik).
import { execSync } from 'node:child_process';
const { c, done } = await import('/tmp/wsapi.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (id, want, ms = 60_000) => { const end = Date.now() + ms; let t; do { t = await c('GET', `/tasks/${id}`); if (want.includes(t.status)) return t; await sleep(700); } while (Date.now() < end); throw new Error(`${t.title}: masih ${t.status}, menunggu ${want}`); };
const mk = (title) => c('POST', '/tasks', { title, project: 'uji' });
const ok = (name, pass, extra = '') => { console.log(pass ? 'LULUS' : 'GAGAL', name, extra); if (!pass) process.exitCode = 1; };
let t = await mk('uji-biasa'); t = await until(t.id, ['completed', 'failed']); ok('selesai tanpa terminal', t.status === 'completed' && t.result.includes('Selesai'), t.error ?? '');
await c('POST', `/tasks/${t.id}/follow-up`, { text: 'tambah lagi' }); t = await until(t.id, ['completed', 'failed']); ok('lanjutan masuk percakapan yang sama', t.result?.includes('Giliran ke-2'), t.result);
t = await mk('uji-tanya'); t = await until(t.id, ['blocked']); ok('pertanyaan muncul', t.question.includes('biru atau hijau'));
await c('POST', `/tasks/${t.id}/respond`, { answer: 'biru' }); t = await until(t.id, ['completed', 'failed']); ok('jawaban sampai', t.result?.includes('biru') && t.result.includes('ke-2'), t.result);
t = await mk('uji-izin a'); t = await until(t.id, ['blocked']); ok('izin muncul', t.question.includes('Jalankan deploy uji')); await c('POST', `/tasks/${t.id}/respond`, { answer: 'Lanjut' }); t = await until(t.id, ['completed', 'failed']); ok('izin diterima', t.result?.includes('Izin: ya'), t.result);
t = await mk('uji-izin b'); await until(t.id, ['blocked']); await c('POST', `/tasks/${t.id}/respond`, { answer: 'Jangan lanjut' }); t = await until(t.id, ['completed', 'failed']); ok('izin ditolak', !t.result?.includes('Izin: ya'), t.result ?? t.error);
t = await mk('uji-lama batal'); await until(t.id, ['running']); await sleep(5000); await c('POST', `/tasks/${t.id}/cancel`); await sleep(9000);
const agents = JSON.parse(execSync('paseo ls --json -g -a', { encoding: 'utf8' })); ok('batal menghentikan agent', !agents.some((a) => a.name === 'uji-lama batal' && a.status === 'running'));
t = await mk('uji-lama restart'); await until(t.id, ['running']); await sleep(5000); execSync('systemctl --user restart paseo workspace-bridge-uji'); t = await until(t.id, ['completed', 'failed'], 150_000); ok('pulih setelah restart', t.status === 'completed' && t.result.includes('ke-2'), t.error ?? t.result);
const n = JSON.parse(execSync('paseo ls --json -g -a', { encoding: 'utf8' })).filter((a) => a.name === 'uji-lama restart').length; ok('tidak ada agent ganda', n === 1, String(n));
await done();
