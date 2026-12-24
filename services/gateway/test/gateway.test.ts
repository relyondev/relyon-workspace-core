import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect as dial, createServer as tcp } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { connect, migrate, type Db } from '../src/db.js';
import { loadManifests } from '../src/modules.js';
import { judgeBackup, judgeServer, nextRun } from '../src/schedules.js';
import { createVault } from '../src/vault.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test';
const root = new URL('../../../', import.meta.url).pathname;
const PASSWORD = 'dummy-owner-password';
const KEY = Buffer.alloc(32, 7);
const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
const ajv = new Ajv2020({ strict: false });
(addFormats as unknown as (a: unknown) => void)(ajv);
ajv.addSchema({ $id: 'spec', ...spec });

let db: Db; let gw: ReturnType<typeof createApp>; let cookie = ''; let module: Server; let moduleUrl = '';

function deref(node: any): any { return node?.$ref ? node.$ref.slice(2).split('/').reduce((o: any, k: string) => o[k.replaceAll('~1', '/')], spec) : node; }
/** Every response in these tests is checked against the published contract. */
function conform(method: string, path: string, status: number, data: unknown) {
  const clean = path.split('?')[0]!;
  const key = Object.keys(spec.paths).find((p) => new RegExp(`^${p.replace(/\{\w+\}/g, '[^/]+')}$`).test(clean));
  expect(key, `${path} ada di kontrak`).toBeTruthy();
  const op = spec.paths[key!][method.toLowerCase()];
  expect(op, `${method} ${key} ada di kontrak`).toBeTruthy();
  const res = deref(op.responses[String(status)] ?? (status >= 400 ? { $ref: '#/components/responses/Error' } : undefined));
  expect(res, `${method} ${key} HTTP ${status} ada di kontrak`).toBeTruthy();
  const schema = JSON.parse(JSON.stringify(res.content['application/json'].schema).replaceAll('"#/', '"spec#/'));
  const validate = ajv.compile(schema);
  expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
}
async function api(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  else if (!opts.anon) { headers.cookie = cookie; headers['x-workspace'] ??= '1'; }
  const res = await gw.app.request(`/api/v1${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const data: any = await res.json();
  conform(method, `/api/v1${path}`, res.status, data);
  return { status: res.status, data, res };
}
const client = async (name: string, scopes: string[]) => (await api('POST', '/clients', { body: { name, scopes } })).data.token as string;
async function mcp(token: string, name: string, args: object = {}) {
  const res = await gw.app.request('/mcp', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as any).result as { isError?: boolean; content: { text: string }[] };
}
const make = async () => createApp({ db, ownerPassword: PASSWORD, secretsKey: KEY, secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: await loadManifests(`${root}integrations`), env: { MEMORY_HEALTH_URL: moduleUrl } });

beforeAll(async () => {
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error('Tes hanya boleh memakai database berakhiran _test');
  const admin = new pg.Client(url.replace(/\/[^/]+$/, '/postgres'));
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  db = connect(url);
  const dir = new URL('../migrations', import.meta.url).pathname;
  await migrate(db, dir);
  await migrate(db, dir);
  module = createServer((_, res) => res.end('ok')).listen(0);
  moduleUrl = `http://localhost:${(module.address() as { port: number }).port}/health`;
});
afterAll(async () => { module.close(); await db.end(); });
beforeEach(async () => {
  await db.query('truncate deployments, terminals, vault_check, machines, secret_requests, secrets, tasks, activity, clients, owner_sessions, module_state, runtime_sessions cascade');
  await db.query(`delete from schedules where kind = 'agent'`); await db.query('truncate schedule_runs'); await db.query('update schedules set next_at = null, enabled = true');
  gw = await make();
  const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  cookie = res.headers.get('set-cookie')!.split(';')[0]!;
});

describe('batas ukuran', () => {
  it('menolak body besar yang dikirim tanpa content-length sebelum login', async () => {
    let sent = 0;
    const body = new ReadableStream({ pull(ctl) { if (sent++ > 40) ctl.close(); else ctl.enqueue(new Uint8Array(65536).fill(97)); } });
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', body, headers: { 'content-type': 'application/json' }, duplex: 'half' } as RequestInit);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain('melebihi batas');
  });
});

describe('skenario utama', () => {
  it('MCP membuat task, worker bertanya, Mike menjawab, hasil terbaca lewat MCP', async () => {
    const harness = await client('claude', ['tasks:read', 'tasks:write']);
    const worker = await client('worker', ['tasks:work']);
    const task = JSON.parse((await mcp(harness, 'create_task', { title: 'Deploy landing' })).content[0]!.text);
    expect((await api('POST', '/worker/claim', { token: worker })).data.task.id).toBe(task.id);
    await api('POST', `/tasks/${task.id}/report`, { token: worker, body: { status: 'blocked', question: 'Lanjut?' } });
    expect((await api('GET', '/overview')).data.blocked[0].question).toBe('Lanjut?');
    await api('POST', `/tasks/${task.id}/respond`, { body: { answer: 'Lanjut' } });
    expect((await api('POST', '/worker/claim', { token: worker })).data.task.answer).toBe('Lanjut');
    await api('POST', `/tasks/${task.id}/report`, { token: worker, body: { status: 'completed', result: 'Beres' } });
    const done = JSON.parse((await mcp(harness, 'get_task', { id: task.id })).content[0]!.text);
    expect(done).toMatchObject({ status: 'completed', result: 'Beres', source: 'claude' });
    const log = (await api('GET', `/activity?target=${task.id}`)).data.activity.map((a: any) => a.action);
    expect(log).toEqual(['task.completed', 'task.start', 'task.respond', 'task.blocked', 'task.start', 'task.create']);
  });

  it('data tetap ada setelah gateway dibuat ulang', async () => {
    const { data } = await api('POST', '/tasks', { body: { title: 'Tahan restart' } });
    gw = await make();
    expect((await api('GET', `/tasks/${data.id}`)).data.title).toBe('Tahan restart');
  });
});

describe('akses', () => {
  it('tanpa login ditolak', async () => {
    expect((await api('GET', '/tasks', { anon: true })).status).toBe(401);
    expect((await gw.app.request('/mcp', { method: 'POST' })).status).toBe(401);
  });
  it('token baca tidak bisa membuat task lewat REST maupun MCP, dan penolakannya tercatat', async () => {
    const token = await client('pembaca', ['tasks:read']);
    expect((await api('POST', '/tasks', { token, body: { title: 'x' } })).status).toBe(403);
    expect((await mcp(token, 'create_task', { title: 'x' })).isError).toBe(true);
    expect((await api('GET', '/tasks')).data.tasks).toHaveLength(0);
    expect((await api('GET', '/activity')).data.activity.filter((a: any) => a.outcome === 'denied' && a.actor === 'pembaca')).toHaveLength(2);
  });
  it('client dengan semua scope tetap tidak bisa menjawab task atau membuat client', async () => {
    const token = await client('kuat', ['tasks:read', 'tasks:write', 'tasks:work', 'modules:read', 'activity:read']);
    const { data } = await api('POST', '/tasks', { token, body: { title: 'x' } });
    expect((await api('POST', `/tasks/${data.id}/respond`, { token, body: { answer: 'ya' } })).status).toBe(403);
    expect((await api('POST', '/clients', { token, body: { name: 'baru', scopes: ['tasks:read'] } })).status).toBe(403);
  });
  it('client yang dicabut langsung ditolak', async () => {
    const token = await client('sementara', ['tasks:read']);
    const id = (await api('GET', '/clients')).data.clients[0].id;
    await api('DELETE', `/clients/${id}`);
    expect((await api('GET', '/tasks', { token })).status).toBe(401);
  });
  it('sesi browser tanpa header x-workspace tidak bisa menulis', async () => {
    expect((await api('POST', '/tasks', { body: { title: 'x' }, headers: { 'x-workspace': '0' } })).status).toBe(403);
  });
  it('password salah dibatasi, cookie aman', async () => {
    for (let i = 0; i < 5; i++) expect((await api('POST', '/auth/login', { anon: true, body: { password: 'salah' } })).status).toBe(401);
    expect((await api('POST', '/auth/login', { anon: true, body: { password: PASSWORD } })).status).toBe(429);
    gw = await make();
    const { res } = await api('POST', '/auth/login', { anon: true, body: { password: PASSWORD } });
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly.*Secure.*SameSite=Strict/);
  });
  it('logout mematikan sesi', async () => {
    await api('POST', '/auth/logout');
    expect((await api('GET', '/auth/me')).status).toBe(401);
  });
});

describe('aturan task', () => {
  it('dua worker tidak mendapat task yang sama', async () => {
    const [a, b] = [await client('wa', ['tasks:work']), await client('wb', ['tasks:work'])];
    for (let i = 0; i < 10; i++) await api('POST', '/tasks', { body: { title: `t${i}` } });
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => api('POST', '/worker/claim', { token: i % 2 ? a : b })));
    const ids = got.map((g) => g.data.task?.id).filter(Boolean);
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
  });
  it('claim memilih harness yang siap, dan task selesai bisa dilanjutkan', async () => {
    const w = await client('kerja', ['tasks:work']); const mk = async (title: string, agent?: string) => (await api('POST', '/tasks', { body: { title, agent } })).data;
    const codex = await mk('khusus codex', 'codex'); const bebas = await mk('bebas');
    expect(codex.agent).toBe('codex');
    expect((await api('POST', '/worker/claim', { token: w, body: { agents: ['claude'], resume_only: true } })).data.task).toBeNull();
    expect((await api('POST', '/worker/claim', { token: w, body: { agents: ['claude'] } })).data.task.id).toBe(bebas.id);
    expect((await api('POST', '/worker/claim', { token: w, body: { agents: ['claude'] } })).data.task).toBeNull();
    await api('POST', `/tasks/${bebas.id}/report`, { token: w, body: { status: 'completed', result: 'beres' } });
    expect((await api('POST', `/tasks/${bebas.id}/follow-up`, { token: w, body: { text: 'lagi' } })).status).toBe(403);
    expect((await api('POST', `/tasks/${bebas.id}/follow-up`, { body: { text: 'lagi' } })).data.status).toBe('queued');
    expect((await api('POST', '/worker/claim', { token: w, body: { agents: ['claude'], resume_only: true } })).data.task.answer).toBe('lagi');
  });

  it('worker lain tidak bisa melaporkan task yang bukan miliknya, dan task batal tidak bisa diselesaikan', async () => {
    const [a, b] = [await client('wa', ['tasks:work']), await client('wb', ['tasks:work'])];
    const { data } = await api('POST', '/tasks', { body: { title: 't' } });
    await api('POST', '/worker/claim', { token: a });
    const report = { status: 'completed', result: 'x' };
    expect((await api('POST', `/tasks/${data.id}/report`, { token: b, body: report })).status).toBe(409);
    await api('POST', `/tasks/${data.id}/cancel`);
    expect((await api('POST', `/tasks/${data.id}/report`, { token: a, body: report })).status).toBe(409);
    expect((await api('POST', `/tasks/${data.id}/retry`)).data.status).toBe('queued');
  });
  it('idempotency key yang sama tidak membuat task dobel', async () => {
    const opts = { body: { title: 'sekali' }, headers: { 'idempotency-key': 'k1' } };
    const first = await api('POST', '/tasks', opts);
    const second = await api('POST', '/tasks', opts);
    expect([first.status, second.status, second.data.id]).toEqual([201, 200, first.data.id]);
  });
  it('input salah dijawab error terstruktur', async () => {
    expect((await api('POST', '/tasks', { body: { title: ' ' } })).data.error.code).toBe('bad_request');
    expect((await api('GET', '/tasks/bukan-uuid')).status).toBe(404);
  });
});

describe('percakapan', () => {
  const say = async (id: string) => (await api('GET', `/tasks/${id}/messages`)).data.messages.map((x: any) => [x.role, x.kind, x.author, x.body]);
  it('semua pesan tersimpan, juga saat hasil task ditimpa lanjutan', async () => {
    const worker = await client('worker', ['tasks:work']);
    const { data: task } = await api('POST', '/tasks', { body: { title: 'Judul', body: 'Isi' } });
    const claim = () => api('POST', '/worker/claim', { token: worker });
    const report = (body: object) => api('POST', `/tasks/${task.id}/report`, { token: worker, body });
    await claim(); await report({ status: 'blocked', question: 'Biru?' });
    await api('POST', `/tasks/${task.id}/respond`, { body: { answer: 'Ya' } });
    await claim(); await report({ status: 'completed', result: 'Hasil satu' });
    await api('POST', `/tasks/${task.id}/follow-up`, { body: { text: 'Lagi' } });
    await claim(); await report({ status: 'failed', error: 'Rusak' });
    expect(await say(task.id)).toEqual([['user', 'prompt', 'mike', 'Judul\n\nIsi'], ['agent', 'question', 'worker', 'Biru?'], ['user', 'answer', 'mike', 'Ya'], ['agent', 'result', 'worker', 'Hasil satu'], ['user', 'prompt', 'mike', 'Lagi'], ['agent', 'error', 'worker', 'Rusak']]);
    // aksi yang ditolak tidak boleh meninggalkan pesan
    expect((await report({ status: 'completed', result: 'Terlambat' })).status).toBe(409);
    expect(await say(task.id)).toHaveLength(6);
  });

  it('kirim ke semua agent membuat percakapan terpisah dan balasannya tidak tercampur', async () => {
    const worker = await client('worker', ['tasks:work']);
    const send = () => api('POST', '/chats', { body: { text: 'Cek status\nlengkap', agents: ['claude', 'codex', 'antigravity', 'claude'], project: 'demo' }, headers: { 'idempotency-key': 'k1' } });
    const { status, data } = await send();
    expect(status).toBe(201);
    expect(data.tasks.map((t: any) => t.agent)).toEqual(['claude', 'codex', 'antigravity']);
    expect((await send()).data.tasks.map((t: any) => t.id)).toEqual(data.tasks.map((t: any) => t.id));
    for (const agent of ['codex', 'claude', 'antigravity']) {
      const { task } = (await api('POST', '/worker/claim', { token: worker, body: { agents: [agent] } })).data;
      expect(task).toMatchObject({ agent, title: 'Cek status', body: 'Cek status\nlengkap', project: 'demo' });
      await api('POST', `/tasks/${task.id}/report`, { token: worker, body: { status: 'completed', result: `Balasan ${agent}` } });
    }
    for (const t of data.tasks) expect((await say(t.id)).at(-1)).toEqual(['agent', 'result', 'worker', `Balasan ${t.agent}`]);
    const { chats } = (await api('GET', '/chats')).data;
    expect(chats).toHaveLength(3);
    expect(new Set(chats.map((x: any) => x.group_id)).size).toBe(1);
    expect((await api('GET', '/chats?agent=codex')).data.chats).toMatchObject([{ agent: 'codex', last_role: 'agent', last_text: 'Balasan codex', messages: 2, can_continue: true }]);
  });

  it('hanya pemilik yang bisa kirim ke agent lewat percakapan', async () => {
    const token = await client('harness', ['tasks:read', 'tasks:write']);
    expect((await api('POST', '/chats', { token, body: { text: 'x', agents: ['claude'] } })).status).toBe(403);
    expect((await api('POST', '/chats', { body: { text: 'x', agents: [] } })).status).toBe(400);
    expect((await api('GET', '/chats', { token })).status).toBe(200);
    expect((await api('GET', '/tasks/11111111-1111-4111-8111-111111111111/messages', { token })).status).toBe(404);
  });
});

describe('modul dan runtime', () => {
  it('menu tetap muncul untuk semua keadaan modul', async () => {
    const status = async () => Object.fromEntries((await api('GET', '/modules')).data.modules.map((m: any) => [m.menu, m.status]));
    await gw.modules.checkAll();
    expect(await status()).toEqual({ ide: 'not_installed', memory: 'online', note: 'not_installed', 'agent-os': 'not_installed', 'agent-worker': 'not_installed' });
    await api('PATCH', '/modules/memory-hindsight', { body: { enabled: false } });
    expect((await status()).memory).toBe('disabled');
    await api('PATCH', '/modules/memory-hindsight', { body: { enabled: true } });
    await new Promise((r) => module.close(r));
    await gw.modules.checkAll();
    expect((await status()).memory).toBe('offline');
  });
  it('sesi yang berhenti melapor menjadi offline', async () => {
    const token = await client('worker', ['tasks:work']);
    await api('POST', '/worker/heartbeat', { token, body: { id: 's1', harness: 'codex', state: 'working' } });
    expect((await api('GET', '/sessions')).data.sessions[0].state).toBe('working');
    await db.query(`update runtime_sessions set seen_at = now() - interval '1 minute'`);
    expect((await api('GET', '/sessions')).data.sessions[0].state).toBe('offline');
  });
  it('koneksi: hanya pemilik, dari data nyata, tanpa nilai secret', async () => {
    const reader = await client('reader', ['modules:read', 'secrets:request', 'machines:read']);
    expect((await api('GET', '/connections', { token: reader })).status).toBe(403);

    // Test 'menu tetap muncul' mematikan server modul palsu. Nyalakan lagi di port yang sama supaya test ini tidak bergantung urutan.
    if (!module.listening) await new Promise<void>((resolve) => module.listen(Number(new URL(moduleUrl).port), resolve));

    await gw.modules.checkAll();
    const worker = await client('bridge', ['tasks:work']);
    await api('POST', '/worker/heartbeat', { token: worker, body: { id: 'claude', harness: 'claude', state: 'idle', last_output: 'Belum login. Buka Terminal, lalu login sekali.' } });
    await api('POST', '/worker/heartbeat', { token: worker, body: { id: 'codex', harness: 'codex', state: 'idle' } });
    await api('POST', '/secrets', { body: { project: 'integrasi', name: 'GITHUB_TOKEN', kind: 'token', value: 'ghp_dummy-nilai-uji' } });

    const res = await api('GET', '/connections');
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.data.connections.map((c: any) => [c.id, c]));
    expect(by['token:GITHUB_TOKEN'].status).toBe('unverified');
    expect(by['token:HOSTINGER_API_TOKEN'].status).toBe('not_configured');
    expect(by['module:memory-hindsight'].status).toBe('connected');
    expect(by['harness:claude']).toMatchObject({ status: 'not_configured', message: 'Belum login.' });
    expect(by['harness:codex'].status).toBe('connected');
    expect(by['harness:antigravity'].status).toBe('not_configured');
    expect(JSON.stringify(res.data)).not.toContain('ghp_dummy-nilai-uji');
  });
});

describe('secrets', () => {
  const save = (name: string, value: string, project = 'demo', kind = 'env') => api('POST', '/secrets', { body: { project, name, kind, value } });

  it('nilai tersimpan terenkripsi dan tidak muncul di daftar, log, atau MCP', async () => {
    const { data } = await save('API_KEY', 'rahasia-dummy-123');
    expect(JSON.stringify((await db.query('select * from secrets')).rows[0].sealed.toString('latin1'))).not.toContain('rahasia-dummy');
    const token = await client('agen', ['secrets:request', 'activity:read']);
    for (const path of ['/secrets', '/activity']) expect(JSON.stringify((await api('GET', path)).data)).not.toContain('rahasia-dummy');
    expect((await mcp(token, 'list_secrets')).content[0]!.text).toContain('API_KEY');
    expect((await mcp(token, 'list_secrets')).content[0]!.text).not.toContain('rahasia-dummy');
    expect((await api('POST', `/secrets/${data.id}/reveal`)).data.value).toBe('rahasia-dummy-123');
    expect((await api('POST', `/secrets/${data.id}/reveal`, { token })).status).toBe(403);
  });

  it('agent baru bisa ambil setelah disetujui, sekali saja, dan hanya yang diminta', async () => {
    await save('A', 'satu'); await save('B', 'dua');
    const token = await client('agen', ['secrets:request']); const other = await client('lain', ['secrets:request']);
    const req = JSON.parse((await mcp(token, 'request_secret', { project: 'demo', names: ['A'], reason: 'uji deploy' })).content[0]!.text);
    expect((await api('POST', `/secret-requests/${req.id}/redeem`, { token })).status).toBe(409);
    expect((await api('POST', `/secret-requests/${req.id}/decide`, { token, body: { decision: 'once' } })).status).toBe(403);
    await api('POST', `/secret-requests/${req.id}/decide`, { body: { decision: 'once' } });
    expect((await api('POST', `/secret-requests/${req.id}/redeem`, { token: other })).status).toBe(404);
    const both = await Promise.all([1, 2].map(() => api('POST', `/secret-requests/${req.id}/redeem`, { token })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 200)!.data.items).toEqual([{ name: 'A', kind: 'env', value: 'satu' }]);
  });

  it('izin satu jam mencakup daftar saat diminta dan berhenti setelah lewat', async () => {
    await save('A', 'satu');
    const token = await client('agen', ['secrets:request']);
    const { data: req } = await api('POST', '/secret-requests', { token, body: { action: 'read', project: 'demo', reason: 'semua env' } });
    await save('BARU', 'tiga');
    await api('POST', `/secret-requests/${req.id}/decide`, { body: { decision: 'hour' } });
    for (let i = 0; i < 2; i++) expect((await api('POST', `/secret-requests/${req.id}/redeem`, { token })).data.items.map((x: any) => x.name)).toEqual(['A']);
    await db.query(`update secret_requests set expires_at = now() - interval '1 second'`);
    expect((await api('POST', `/secret-requests/${req.id}/redeem`, { token })).status).toBe(409);
    expect((await api('GET', `/secret-requests/${req.id}`, { token })).data.status).toBe('expired');
  });

  it('push dari agent hanya tersimpan setelah disetujui, dan yang ditolak dihapus', async () => {
    await save('A', 'lama');
    const token = await client('agen', ['secrets:request']);
    const push = (value: string) => api('POST', '/secret-requests', { token, body: { action: 'push', project: 'demo', reason: 'dari repo', items: [{ name: 'A', kind: 'env', value }] } });
    const no = await push('ditolak');
    await api('POST', `/secret-requests/${no.data.id}/decide`, { body: { decision: 'deny' } });
    expect((await db.query('select sealed from secret_requests')).rows[0].sealed).toBeNull();
    const yes = await push('baru');
    expect((await api('GET', '/secrets')).data.secrets[0].version).toBe(1);
    expect((await api('POST', `/secret-requests/${yes.data.id}/decide`, { body: { decision: 'once' } })).status).toBe(400);
    await api('POST', `/secret-requests/${yes.data.id}/decide`, { body: { decision: 'save' } });
    const [row] = (await api('GET', '/secrets')).data.secrets;
    expect(row).toMatchObject({ version: 2, updated_by: 'agen' });
    expect((await api('POST', `/secrets/${row.id}/reveal`)).data.value).toBe('baru');
  });

  it('kunci enkripsi yang salah menghentikan gateway', async () => {
    await gw.vault.verifyKey();
    await gw.vault.verifyKey();
    await expect(createVault(db, Buffer.alloc(32, 9), null as never).verifyKey()).rejects.toThrow('tidak cocok');
  });

  it('CLI ws menunggu izin, menyuntik env ke perintah, menulis file 600, dan push', async () => {
    await save('NILAI', "a'b \"c\" $HOME");
    const token = await client('cli', ['secrets:request']);
    const server = serve({ fetch: gw.app.fetch, port: 0 });
    await new Promise((r) => server.once('listening', r));
    const dir = mkdtempSync(join(tmpdir(), 'ws-'));
    const ws = async (args: string[], decision: string) => {
      const child = spawn('node', [`${root}bin/ws.mjs`, 'secret', ...args], { env: { ...process.env, WS_TOKEN: token, WS_URL: `http://localhost:${(server.address() as { port: number }).port}` } });
      let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.resume();
      const done = new Promise<number>((r) => child.on('close', (code) => r(code ?? 1)));
      let req: any;
      while (!(req = (await api('GET', '/secret-requests')).data.requests.find((x: any) => x.status === 'pending'))) await new Promise((r) => setTimeout(r, 50));
      await api('POST', `/secret-requests/${req.id}/decide`, { body: { decision } });
      return { code: await done, out };
    };
    const base = ['--project', 'demo', '--reason', 'uji cli'];
    expect(await ws(['run', ...base, '--', 'node', '-e', 'process.stdout.write(process.env.NILAI + String(process.env.WS_TOKEN))'], 'once')).toEqual({ code: 0, out: 'a\'b "c" $HOMEundefined' });
    expect((await ws(['run', ...base, '--', 'node', '-v'], 'deny')).code).toBe(1);
    const file = join(dir, '.env');
    expect((await ws(['pull', ...base, '--out', file], 'once')).code).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await ws(['push', '--project', 'salinan', '--reason', 'uji cli', '--from', file], 'save')).code).toBe(0);
    const copy = (await api('GET', '/secrets')).data.secrets.find((x: any) => x.project === 'salinan');
    expect((await api('POST', `/secrets/${copy.id}/reveal`)).data.value).toBe("a'b \"c\" $HOME");
    server.close(); rmSync(dir, { recursive: true });
  }, 30_000);
});

describe('machine dan file lewat SSH asli', () => {
  let sshd: ChildProcess; let port = 0; const dir = mkdtempSync(join(tmpdir(), 'sshd-')); const home = join(dir, 'data');
  const start = async () => {
    sshd = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', join(dir, 'conf')], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { if (await new Promise((r) => { const s = dial(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }).on('error', () => r(false)); })) return; await new Promise((r) => setTimeout(r, 50)); }
  };
  beforeAll(async () => {
    port = await new Promise((r) => { const s = tcp().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
    for (const f of ['host', 'user', 'wrong']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, f)]);
    mkdirSync(home); mkdirSync('/run/sshd', { recursive: true });
    writeFileSync(join(dir, 'conf'), `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${dir}/host\nAuthorizedKeysFile ${dir}/user.pub\nPasswordAuthentication no\nStrictModes no\nPermitRootLogin yes\nUsePAM no\nPidFile none\nSubsystem sftp internal-sftp\n`);
    await start();
  });
  afterAll(() => { sshd.kill(); rmSync(dir, { recursive: true }); });
  const add = async (keyFile = 'user', name = 'dummy') => {
    const { data: key } = await api('POST', '/secrets', { body: { project: 'ssh', name: `key-${name}`, kind: 'ssh_key', value: readFileSync(join(dir, keyFile), 'utf8') } });
    return (await api('POST', '/machines', { body: { name, host: '127.0.0.1', port, username: userInfo().username, secret_id: key.id } })).data;
  };
  const trusted = async () => { const m = await add(); return (await api('POST', `/machines/${m.id}/trust`, { body: { fingerprint: m.seen_fingerprint } })).data; };

  it('host baru harus dikonfirmasi dulu, lalu online; kunci host yang berubah diblokir', async () => {
    const m = await add();
    expect(m.status).toBe('untrusted');
    expect(m.seen_fingerprint).toBe(execFileSync('ssh-keygen', ['-lf', join(dir, 'host.pub')]).toString().split(' ')[1]);
    expect((await api('GET', `/machines/${m.id}/files`)).status).toBe(409);
    expect((await api('POST', `/machines/${m.id}/trust`, { body: { fingerprint: 'SHA256:palsu' } })).status).toBe(409);
    const on = (await api('POST', `/machines/${m.id}/trust`, { body: { fingerprint: m.seen_fingerprint } })).data;
    expect(on.status).toBe('online'); expect(on.memory).toMatch(/GB/); expect(on.disk).toMatch(/%/);
    gw.machines.closeAll();
    await db.query(`update machines set fingerprint = 'SHA256:lama'`);
    const changed = (await api('POST', `/machines/${m.id}/check`)).data;
    expect(changed).toMatchObject({ status: 'untrusted', message: expect.stringContaining('BERUBAH') });
  });
  it('kunci salah dan host mati memberi alasan yang jelas', async () => {
    const m = await add('wrong');
    expect((await api('POST', `/machines/${m.id}/trust`, { body: { fingerprint: m.seen_fingerprint } })).data.message).toMatch(/ditolak/);
    await db.query('update machines set port = 1');
    expect((await api('POST', `/machines/${m.id}/check`)).data).toMatchObject({ status: 'offline', message: 'Port SSH menolak koneksi' });
    const secret = (await api('GET', '/machines')).data.machines[0].secret_id;
    expect((await api('DELETE', `/secrets/${secret}`)).status).toBe(409);
    expect((await api('DELETE', `/machines/${m.id}`)).status).toBe(200);
    expect((await api('DELETE', `/secrets/${secret}`)).status).toBe(200);
  });
  it('explore, upload, download, edit, rename, dan hapus', async () => {
    const m = await trusted(); const q = (p: string) => encodeURIComponent(join(home, p));
    const raw = (method: string, path: string, body?: Uint8Array | string) => gw.app.request(`/api/v1/machines/${m.id}/files${path}`, { method, headers: { cookie, 'x-workspace': '1' }, body: body as never });
    const bin = new Uint8Array([0, 255, 10, 13, 128]);
    expect((await raw('PUT', `/content?path=${q('a b.bin')}`, bin)).status).toBe(200);
    expect((await raw('PUT', `/content?path=${q('a b.bin')}`, bin)).status).toBe(409);
    const down = await raw('GET', `/content?path=${q('a b.bin')}`);
    expect(new Uint8Array(await down.arrayBuffer())).toEqual(bin); expect(down.headers.get('content-type')).toBe('application/octet-stream');
    const mtime = Number(down.headers.get('x-mtime'));
    expect((await raw('PUT', `/content?path=${q('a b.bin')}&mtime=${mtime - 5}`, 'x')).status).toBe(409);
    expect((await raw('PUT', `/content?path=${q('a b.bin')}&mtime=${mtime}`, 'isi baru')).status).toBe(200);
    expect(readFileSync(join(home, 'a b.bin'), 'utf8')).toBe('isi baru');
    const at = `/machines/${m.id}/files`;
    await api('POST', `${at}/mkdir`, { body: { path: join(home, 'sub') } });
    await api('POST', `${at}/rename`, { body: { from: join(home, 'a b.bin'), to: join(home, 'sub/c.txt') } });
    expect((await api('GET', `${at}?path=${q('')}`)).data.entries).toMatchObject([{ name: 'sub', type: 'folder' }]);
    expect((await api('DELETE', `${at}?path=${q('sub')}`)).status).toBe(409);
    expect((await api('DELETE', `${at}?path=${q('sub/c.txt')}`)).status).toBe(200);
    expect((await api('DELETE', `${at}?path=${q('sub')}`)).status).toBe(200);
    expect(existsSync(join(home, 'sub'))).toBe(false);
    expect((await api('GET', `${at}?path=${q('tidak-ada')}`)).status).toBe(404);
    expect((await api('GET', `${at}?path=relatif`)).status).toBe(400);
  });
  it('token agent tidak bisa membuka file, dan daftar machine tidak memuat kunci', async () => {
    const m = await trusted(); const token = await client('agen', ['machines:read', 'secrets:request']);
    expect((await api('GET', `/machines/${m.id}/files`, { token })).status).toBe(403);
    expect(JSON.stringify(await mcp(token, 'list_machines'))).not.toMatch(/secret_|PRIVATE/);
  });

  /** Reads the event stream the way a browser does. */
  async function view(id: string) {
    const abort = new AbortController();
    const res = await gw.app.request(`/api/v1/terminals/${id}/stream?cols=100&rows=30`, { headers: { cookie }, signal: abort.signal });
    const reader = res.body!.getReader(); let raw = ''; let text = ''; let ended: string | undefined;
    void (async () => { for (;;) { const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined })); if (done) break; raw += new TextDecoder().decode(value); const parts = raw.split('\n\n'); raw = parts.pop()!; for (const p of parts) { const data = p.match(/^data: (.*)$/m); if (!data) continue; const v = JSON.parse(data[1]!); if (p.startsWith('event: end')) ended = v; else text += Buffer.from(v, 'base64').toString(); } } })();
    return { until: (want: string | RegExp) => expect.poll(() => text, { timeout: 8000 }).toMatch(want), ended: () => expect.poll(() => ended, { timeout: 8000 }), close: () => reader.cancel() };
  }
  const type = (id: string, data: string) => api('POST', `/terminals/${id}/input`, { body: { data } });

  it('terminal menyala tanpa ketik ssh, dan sesinya bertahan setelah koneksi serta gateway diganti', async () => {
    const m = await trusted();
    const { data: t } = await api('POST', '/terminals', { body: { name: 'Shell VPS', machine_id: m.id } });
    const first = await view(t.id);
    await first.until(/[$#]/);
    await type(t.id, 'JEJAK=tersimpan-$((40+2)); echo siap-$((1+1))\r');
    await first.until('siap-2');
    expect((await api('GET', '/terminals')).data.terminals[0].live).toBe(true);
    await first.close(); gw.terminals.closeAll();
    gw = await make();
    const second = await view(t.id);
    await second.until(/[$#]/);
    await type(t.id, 'clear; echo "[$JEJAK]"\r');
    await second.until(/\[tersimpan-42\]/);
    await api('DELETE', `/terminals/${t.id}`);
    await second.ended().toBeTruthy();
    expect(() => execFileSync('tmux', ['has-session', '-t', `ws-${t.id.slice(0, 8)}`], { stdio: 'ignore' })).toThrow();
    expect(JSON.stringify((await api('GET', '/activity')).data)).not.toContain('JEJAK');
  }, 40_000);

  it('terminal hanya untuk pemilik dan nama container tidak bisa menyisipkan perintah', async () => {
    const m = await trusted(); const token = await client('agen', ['tasks:read', 'machines:read', 'secrets:request']);
    expect((await api('GET', '/terminals', { token })).status).toBe(403);
    expect((await api('POST', '/terminals', { body: { name: 'x', machine_id: m.id, container: "a'; touch /tmp/kena; '" } })).status).toBe(400);
  });

  it('form deploy menjadi task yang lengkap untuk agent', async () => {
    const m = await trusted(); const worker = await client('worker', ['tasks:work']);
    const base = { machine_id: m.id, public: true, auto_deploy: true };
    const { data: d } = await api('POST', '/deployments', { body: { ...base, source: 'github', repo: 'https://github.com/contoh/landing', project: 'landing', domain: 'Landing.Contoh.dev', push_repo: 'relyondev/landing' } });
    expect(d).toMatchObject({ status: 'queued', domain: 'landing.contoh.dev' });
    const { task } = (await api('POST', '/worker/claim', { token: worker })).data;
    for (const part of ['RUNBOOK.md', 'https://github.com/contoh/landing', 'landing.contoh.dev', 'relyondev/landing', 'Auto deploy saat ada push: ya']) expect(task.body).toContain(part);
    expect((await api('POST', '/deployments', { body: { ...base, source: 'github', repo: 'https://github.com/contoh/landing', project: 'landing' } })).status).toBe(409);
    for (const bad of [{ repo: 'https://evil.dev/a/b' }, { repo: 'https://github.com/a/b', domain: 'x; rm' }, { repo: 'https://github.com/a/b', public: false, domain: 'a.dev' }]) expect((await api('POST', '/deployments', { body: { ...base, source: 'github', project: 'lain', ...bad } })).status).toBe(400);
  });
  it('Compose manual diperiksa sebelum dikirim', async () => {
    const compose = 'services:\n  web:\n    image: nginx\n    ports: ["8080:80", "127.0.0.1:9:9"]\n    volumes: ["/var/run/docker.sock:/s", "data:/d"]\n';
    const { data } = await api('POST', '/deployments/review', { body: { compose } });
    expect(data).toEqual({ services: ['web'], risks: ['web mendapat akses Docker penuh', 'web membuka port 8080:80 ke semua jaringan'] });
    for (const bad of ['services: [', 'halo', 'services: {web: {}}']) expect((await api('POST', '/deployments/review', { body: { compose: bad } })).status).toBe(400);
  });
});

describe('library bersama', () => {
  it('semua harness melihat skill, plugin, dan tool yang sama lewat MCP', async () => {
    const token = await client('codex', ['library:read']);
    const lib = JSON.parse((await mcp(token, 'list_library')).content[0]!.text);
    expect(lib).toEqual((await api('GET', '/library')).data);
    expect(lib.skills).toContainEqual(expect.objectContaining({ name: 'deploy-project', problem: null }));
    expect(JSON.parse((await mcp(token, 'get_skill', { name: 'deploy-project' })).content[0]!.text).content).toContain('RUNBOOK.md');
    for (const bad of ['..', '..%2f..%2fREADME.md', 'tidak-ada']) expect((await gw.app.request(`/api/v1/library/skills/${bad}`, { headers: { cookie } })).status).toBe(404);
  });
  it('ws mengumpulkan skill dari harness lalu memasangnya ke semua harness, dan menjalankan tool', () => {
    const home = mkdtempSync(join(tmpdir(), 'home-')); const lib = join(home, 'workspace/library');
    mkdirSync(join(lib, 'skills/bersama'), { recursive: true }); mkdirSync(join(lib, 'tools/sapa'), { recursive: true }); mkdirSync(join(home, '.claude/skills/khusus'), { recursive: true });
    writeFileSync(join(lib, 'skills/bersama/SKILL.md'), 'x'); writeFileSync(join(home, '.claude/skills/khusus/SKILL.md'), 'y');
    writeFileSync(join(lib, 'tools/sapa/tool.json'), JSON.stringify({ description: 'd', command: ['./jalan.sh'] })); writeFileSync(join(lib, 'tools/sapa/jalan.sh'), '#!/bin/sh\necho "halo $1"\n', { mode: 0o755 });
    const ws = (...a: string[]) => execFileSync('node', [`${root}bin/ws.mjs`, ...a], { env: { PATH: process.env.PATH, HOME: home } }).toString();
    expect(ws('library', 'collect')).toContain('disalin: khusus');
    expect(ws('library', 'link')).toContain('Claude Code sudah punya khusus sendiri');
    for (const at of ['.claude/skills/bersama', '.agents/skills/khusus', '.gemini/config/skills/khusus']) expect(existsSync(join(home, at, 'SKILL.md'))).toBe(true);
    rmSync(join(lib, 'skills/bersama'), { recursive: true }); ws('library', 'link');
    expect(existsSync(join(home, '.agents/skills/khusus'))).toBe(true);
    expect(() => execFileSync('ls', ['-d', join(home, '.agents/skills/bersama')], { stdio: 'ignore' })).toThrow();
    expect(ws('tool', 'run', 'sapa', '--', 'Mike')).toBe('halo Mike\n');
    rmSync(home, { recursive: true });
  });
});

describe('jadwal', () => {
  const input = { name: 'Cek issue', cron: '0 7 * * *', title: 'Cek issue baru', agent: 'codex' };
  const setNext = (id: string, at: Date) => db.query('update schedules set next_at = $2 where id = $1', [id, at]);
  it('memakai jam WIB dan menolak format salah', async () => {
    expect(nextRun('0 7 * * *', 'Asia/Jakarta', new Date('2026-12-22T01:00:00Z')).toISOString()).toBe('2026-12-23T00:00:00.000Z');
    expect((await api('POST', '/schedules', { body: { ...input, cron: 'besok pagi' } })).status).toBe(400);
    const c = await client('pembaca', ['tasks:read']);
    expect((await api('POST', '/schedules', { token: c, body: input })).status).toBe(403);
  });
  it('dua gateway bersamaan hanya membuat satu task', async () => {
    const s = (await api('POST', '/schedules', { body: input })).data; await setNext(s.id, new Date(Date.now() - 1000));
    const other = await make();
    await Promise.all([gw.schedules.tick(), other.schedules.tick(), gw.schedules.tick(), other.schedules.tick()]);
    const { tasks } = (await api('GET', '/tasks')).data; expect(tasks).toHaveLength(1); expect(tasks[0]).toMatchObject({ title: 'Cek issue baru', agent: 'codex', source: 'jadwal: Cek issue' });
    expect((await api('GET', `/schedules/${s.id}/runs`)).data.runs).toMatchObject([{ trigger: 'jadwal', status: 'running' }]);
  });
  it('setelah mati lama hanya menyusul satu kali, dan jeda tidak menyusul', async () => {
    const s = (await api('POST', '/schedules', { body: input })).data; await setNext(s.id, new Date(Date.now() - 5 * 86400_000));
    await gw.schedules.tick(); await gw.schedules.tick();
    expect((await api('GET', `/schedules/${s.id}/runs`)).data.runs).toMatchObject([{ trigger: 'susulan' }]);
    expect((await api('PATCH', `/schedules/${s.id}`, { body: { enabled: false } })).data.next_at).toBeNull();
    await gw.schedules.tick(); expect((await api('GET', '/tasks')).data.tasks).toHaveLength(1);
    expect(new Date((await api('PATCH', `/schedules/${s.id}`, { body: { enabled: true } })).data.next_at).getTime()).toBeGreaterThan(Date.now());
    expect((await api('DELETE', `/schedules/${s.id}`)).status).toBe(200);
  });
  it('cek bawaan yang gagal terlihat, dan tidak bisa dihapus', async () => {
    const list = (await api('GET', '/schedules')).data.schedules; const backup = list.find((x: any) => x.kind === 'backup');
    const ran = (await api('POST', `/schedules/${backup.id}/run`)).data; expect(ran.last).toMatchObject({ status: 'failed', detail: 'Belum ada Machine.' });
    expect((await api('GET', '/activity')).data.activity.some((a: any) => a.action === 'schedule.failed' && a.outcome === 'error')).toBe(true);
    expect((await api('DELETE', `/schedules/${backup.id}`)).status).toBe(409);
    expect((await api('POST', `/schedules/${list.find((x: any) => x.kind === 'summary').id}/run`)).data.last.status).toBe('ok');
  });
  it('menilai server dan backup', () => {
    expect(judgeServer('disk=46\nfree=4800\nbad=,').ok).toBe(true);
    expect(judgeServer('disk=91\nfree=300\nbad=web,').detail).toBe('disk terpakai 91%; RAM tersisa 300 MB; container bermasalah: web');
    expect(judgeServer('').ok).toBe(false); expect(judgeBackup('').ok).toBe(false); expect(judgeBackup('30 90000').ok).toBe(false); expect(judgeBackup('0 21956').ok).toBe(true);
  });
});
