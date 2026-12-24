// Agent tiruan ber-protokol ACP untuk menguji runtime tanpa akun AI. Tidak menjalankan perintah apa pun.
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';

const dir = join(homedir(), '.cache/fake-acp'); mkdirSync(dir, { recursive: true });
const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const waiting = new Map(); const cancelled = new Set(); let next = 1;
const say = (sessionId, text) => out({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ask = (sessionId, title) => new Promise((resolve) => {
  const id = `p${next++}`; waiting.set(id, resolve);
  out({ id, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: id, title, kind: 'execute', status: 'pending' }, options: [{ optionId: 'ya', name: 'Izinkan', kind: 'allow_once' }, { optionId: 'tidak', name: 'Tolak', kind: 'reject_once' }] } });
});
async function prompt(id, { sessionId, prompt: blocks }) {
  const text = blocks.map((b) => b.text ?? '').join('\n'); const log = join(dir, sessionId);
  appendFileSync(log, `${text.split('\n')[0]}\n`);
  const turns = readFileSync(log, 'utf8').trim().split('\n').length;
  cancelled.delete(sessionId);
  if (/uji-lama/.test(text)) for (let i = 0; i < 240 && !cancelled.has(sessionId); i++) await sleep(500);
  if (cancelled.has(sessionId)) return out({ id, result: { stopReason: 'cancelled' } });
  if (/uji-izin/.test(text)) { const r = await ask(sessionId, 'Jalankan deploy uji'); say(sessionId, `Izin: ${r?.outcome?.optionId ?? 'batal'}. Giliran ke-${turns}.`); }
  else if (/uji-tanya/.test(text) && turns === 1) say(sessionId, 'Ada dua pilihan.\nTANYA_MIKE: Pakai warna biru atau hijau?');
  else say(sessionId, `Selesai. Giliran ke-${turns}. Pesan: ${text.split('\n')[0]}`);
  out({ id, result: { stopReason: 'end_turn' } });
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (!m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'fake', version: '1' }, authMethods: [] } });
  else if (m.method === 'session/new') out({ id: m.id, result: { sessionId: randomUUID() } });
  else if (m.method === 'session/load') existsSync(join(dir, m.params.sessionId)) ? out({ id: m.id, result: {} }) : out({ id: m.id, error: { code: -32602, message: 'sesi tidak ada' } });
  else if (m.method === 'session/prompt') void prompt(m.id, m.params);
  else if (m.method === 'session/cancel') cancelled.add(m.params.sessionId);
  else if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: 'tidak didukung' } });
});
