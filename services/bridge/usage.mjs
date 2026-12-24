// Penghimpun pemakaian token dari log lokal Claude Code dan Codex (3.1).
// Hanya angka usage, model, dan waktu yang dibaca. Isi percakapan tidak disimpan atau dikirim.
// Dipakai bridge (tiap 15 menit di server) dan `ws usage push` (mesin lain, dengan token sendiri).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WIB_MS = 7 * 3600_000;
/** Hari kalender WIB dari timestamp ISO. Null kalau timestamp tidak terbaca. */
export function dayOf(ts) {
  const t = Date.parse(ts);
  return Number.isFinite(t) ? new Date(t + WIB_MS).toISOString().slice(0, 10) : null;
}
const n = (x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };

/**
 * Claude Code menulis pesan yang sama berkali-kali (satu baris per blok isi) dan menyalin riwayat ke berkas
 * sesi yang dilanjutkan, jadi dihitung sekali per message.id. `seen` dipakai bersama antar berkas.
 * Model "<synthetic>" adalah pesan lokal tanpa panggilan API.
 */
export function claudeEvents(lines, seen = new Map()) {
  for (const line of lines) {
    const d = parse(line);
    const m = d?.type === 'assistant' ? d.message : null;
    if (!m || typeof m.usage !== 'object' || !m.usage || !m.model || m.model === '<synthetic>') continue;
    const day = dayOf(d.timestamp);
    if (!day) continue;
    const u = m.usage;
    const ev = { harness: 'claude', model: String(m.model), ts: Date.parse(d.timestamp), input: n(u.input_tokens), output: n(u.output_tokens), cache_read: n(u.cache_read_input_tokens), cache_write: n(u.cache_creation_input_tokens) };
    const key = m.id ?? d.requestId ?? d.uuid;
    const old = seen.get(key);
    if (old) {
      for (const k of ['input', 'output', 'cache_read', 'cache_write']) old[k] = Math.max(old[k], ev[k]);
      old.ts = Math.min(old.ts, ev.ts);
    } else seen.set(key, ev);
  }
  return seen;
}

const FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens'];
/**
 * Codex mencatat total kumulatif di tiap token_count. Yang dihitung adalah selisih dari total sebelumnya, jadi
 * kejadian ganda dengan total sama tidak terhitung dua kali. Kalau total turun (sesi dimulai ulang), total baru
 * dianggap selisihnya. input_tokens Codex sudah mencakup token cache, jadi cache dikurangkan dari input.
 */
export function codexEvents(lines) {
  const out = []; let model = 'tidak diketahui'; let prev = null;
  for (const line of lines) {
    const d = parse(line);
    const p = d?.payload;
    if (!p || typeof p !== 'object') continue;
    if (d.type === 'turn_context' && typeof p.model === 'string') { model = p.model; continue; }
    if (d.type !== 'event_msg' || p.type !== 'token_count') continue;
    const total = p.info?.total_token_usage;
    if (!total || typeof total !== 'object') continue;
    const cur = Object.fromEntries(FIELDS.map((k) => [k, n(total[k])]));
    const reset = prev && FIELDS.some((k) => cur[k] < prev[k]);
    const delta = Object.fromEntries(FIELDS.map((k) => [k, prev && !reset ? cur[k] - prev[k] : cur[k]]));
    prev = cur;
    if (!FIELDS.some((k) => delta[k] > 0)) continue;
    const ts = Date.parse(d.timestamp);
    if (!Number.isFinite(ts)) continue;
    out.push({ harness: 'codex', model, ts, input: Math.max(0, delta.input_tokens - delta.cached_input_tokens), output: delta.output_tokens, cache_read: Math.min(delta.cached_input_tokens, delta.input_tokens), cache_write: delta.cache_write_input_tokens });
  }
  return out;
}

function files(dir, accept, since) {
  const found = [];
  const walk = (d) => {
    let entries; try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && accept(e.name)) { try { if (statSync(p).mtimeMs >= since) found.push(p); } catch { /* hilang saat dibaca */ } }
    }
  };
  if (existsSync(dir)) walk(dir);
  return found;
}
const linesOf = (file) => { try { return readFileSync(file, 'utf8').split('\n'); } catch { return []; } };

/**
 * Memindai log lokal dan merangkum per hari (WIB), harness, dan model untuk `days` hari terakhir.
 * Hasil: [{ day, rows: [{ harness, model, input, output, cache_read, cache_write, requests }] }], hari terlama dulu.
 */
export function scan({ days = 45, now = Date.now(), claudeDir, codexDirs } = {}) {
  const home = homedir();
  claudeDir ??= process.env.CLAUDE_PROJECTS_DIR ?? join(home, '.claude', 'projects');
  codexDirs ??= process.env.CODEX_SESSIONS_DIRS?.split(',') ?? [join(home, '.codex', 'sessions'), join(home, '.codex', 'archived_sessions')];
  const firstDay = dayOf(new Date(now - (days - 1) * 86_400_000).toISOString());
  // Berkas yang terakhir diubah sebelum jendela ini tidak mungkin berisi pesan di dalamnya.
  const since = now - (days + 1) * 86_400_000;

  const events = [];
  const seen = new Map();
  for (const f of files(claudeDir, (name) => name.endsWith('.jsonl'), since)) claudeEvents(linesOf(f), seen);
  events.push(...seen.values());
  // Sesi yang sama bisa ada di sessions/ dan archived_sessions/: nama berkasnya unik per sesi, jadi dihitung sekali.
  const codexFiles = new Map();
  for (const dir of codexDirs) for (const f of files(dir, (name) => /^rollout-.*\.jsonl$/.test(name), since)) {
    const old = codexFiles.get(basename(f));
    if (!old || statSync(f).size > statSync(old).size) codexFiles.set(basename(f), f);
  }
  for (const f of codexFiles.values()) events.push(...codexEvents(linesOf(f)));

  const buckets = new Map();
  for (const ev of events) {
    const day = dayOf(new Date(ev.ts).toISOString());
    if (!day || day < firstDay) continue;
    const key = `${day}\u0000${ev.harness}\u0000${ev.model}`;
    const b = buckets.get(key) ?? { day, harness: ev.harness, model: ev.model, input: 0, output: 0, cache_read: 0, cache_write: 0, requests: 0 };
    b.input += ev.input; b.output += ev.output; b.cache_read += ev.cache_read; b.cache_write += ev.cache_write; b.requests += 1;
    buckets.set(key, b);
  }
  const perDay = new Map();
  for (const { day, ...row } of buckets.values()) perDay.set(day, [...(perDay.get(day) ?? []), row]);
  return [...perDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, rows]) => ({ day, rows: rows.sort((a, b) => (a.harness + a.model < b.harness + b.model ? -1 : 1)) }));
}

/** Mengirim hasil pindai ke gateway, per 60 hari. Mengembalikan jumlah hari yang dikirim. */
export async function push({ base, token, machine, days, ...opts }) {
  const result = scan({ days, ...opts });
  for (let i = 0; i < result.length; i += 60) {
    const res = await fetch(`${base}/api/v1/usage`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ machine, days: result.slice(i, i + 60) }), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`usage: HTTP ${res.status}`);
  }
  return result.length;
}

export const machineName = () => process.env.USAGE_MACHINE ?? hostname();

// Dijalankan langsung: node usage.mjs [--dry] [--days N]. Tanpa --dry butuh WS_URL dan WS_TOKEN (atau WORKER_TOKEN).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const dry = argv.includes('--dry');
  const days = Number(argv[argv.indexOf('--days') + 1]) || 45;
  try {
    if (dry) {
      const result = scan({ days });
      const total = {};
      for (const { rows } of result) for (const r of rows) { const k = `${r.harness} ${r.model}`; const t = (total[k] ??= { input: 0, output: 0, cache_read: 0, cache_write: 0, requests: 0 }); for (const f of Object.keys(t)) t[f] += r[f]; }
      console.log(JSON.stringify({ hari: result.length, per_model: total }, null, 2));
    } else {
      const token = process.env.WS_TOKEN ?? process.env.WORKER_TOKEN;
      if (!token) throw new Error('WS_TOKEN belum diisi');
      const sent = await push({ base: process.env.WS_URL ?? 'http://localhost:4100', token, machine: machineName(), days });
      console.log(`usage: ${sent} hari dikirim dari ${machineName()}`);
    }
  } catch (err) { console.error(err.message); process.exit(1); }
}
