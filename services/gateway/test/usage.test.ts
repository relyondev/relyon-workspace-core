import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { connect, migrate, type Db } from '../src/db.js';
// @ts-expect-error modul bridge adalah .mjs tanpa tipe
import { claudeEvents, codexEvents, dayOf, push, scan } from '../../bridge/usage.mjs';

const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test');
const DB_NAME = 'workspace_usage_test';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const PASSWORD = 'dummy-owner-password';
const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
const ajv = new Ajv2020({ strict: false });
(addFormats as unknown as (a: unknown) => void)(ajv);
ajv.addSchema({ $id: 'spec', ...spec });

const PRIVATE = 'isi percakapan yang tidak boleh ikut';
const claude = (id: string, timestamp: string, usage: object, model = 'claude-uji-1') => JSON.stringify({ type: 'assistant', timestamp, requestId: `req-${id}`, uuid: Math.random().toString(), message: { id, model, role: 'assistant', content: [{ type: 'text', text: PRIVATE }], usage } });
const u = (input_tokens: number, output_tokens: number, cache_read_input_tokens = 0, cache_creation_input_tokens = 0) => ({ input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens });
const turn = (model: string) => JSON.stringify({ type: 'turn_context', timestamp: '2026-12-20T01:00:00Z', payload: { model } });
const tokens = (timestamp: string, input: number, cached: number, output: number) => JSON.stringify({ type: 'event_msg', timestamp, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, total_tokens: input + output } } } });

describe('penghimpun log', () => {
  let dir = '';
  const NOW = Date.parse('2026-12-24T05:00:00Z');
  const put = (file: string, lines: string[]) => { const p = join(dir, file); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, lines.join('\n')); utimesSync(p, new Date(NOW), new Date(NOW)); };
  const run = (days = 30) => scan({ days, now: NOW, claudeDir: join(dir, 'claude'), codexDirs: [join(dir, 'codex/sessions'), join(dir, 'codex/archived_sessions')] });
  beforeEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), 'ws-usage-')); });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('hari dihitung dalam WIB', () => {
    expect(dayOf('2026-12-20T16:59:59Z')).toBe('2026-12-20');
    expect(dayOf('2026-12-20T17:00:00Z')).toBe('2026-12-21');
    expect(dayOf('bukan tanggal')).toBeNull();
  });

  it('Claude: pesan yang ditulis berkali-kali dihitung sekali, juga lintas berkas', () => {
    const seen = claudeEvents([claude('m1', '2026-12-20T01:00:05Z', u(10, 5, 100, 20)), claude('m1', '2026-12-20T01:00:00Z', u(10, 50, 100, 20)), '', 'baris rusak {']);
    claudeEvents([claude('m1', '2026-12-20T01:00:05Z', u(10, 50, 100, 20)), claude('m2', '2026-12-20T02:00:00Z', u(1, 2))], seen);
    expect(seen.size).toBe(2);
    expect(seen.get('m1')).toMatchObject({ input: 10, output: 50, cache_read: 100, cache_write: 20, ts: Date.parse('2026-12-20T01:00:00Z') });
    expect(claudeEvents([claude('x', '2026-12-20T01:00:00Z', u(9, 9), '<synthetic>'), JSON.stringify({ type: 'user', message: { usage: u(1, 1) } })]).size).toBe(0);
  });

  it('Codex: selisih total kumulatif, kejadian ganda tidak terhitung, cache dipisah dari input', () => {
    const ev = codexEvents([turn('gpt-uji'), tokens('2026-12-20T01:00:00Z', 1000, 400, 10), tokens('2026-12-20T01:00:01Z', 1000, 400, 10), tokens('2026-12-20T01:05:00Z', 2500, 1600, 30), turn('gpt-lain'), tokens('2026-12-20T01:06:00Z', 300, 100, 7)]);
    expect(ev).toHaveLength(3);
    expect(ev[0]).toMatchObject({ model: 'gpt-uji', input: 600, cache_read: 400, output: 10 });
    expect(ev[1]).toMatchObject({ model: 'gpt-uji', input: 300, cache_read: 1200, output: 20 });
    // total turun: sesi dimulai ulang, jadi total baru dihitung penuh
    expect(ev[2]).toMatchObject({ model: 'gpt-lain', input: 200, cache_read: 100, output: 7 });
  });

  it('angka cocok dengan log contoh, dan isi percakapan tidak ikut', () => {
    put('claude/proyek-a/sesi1.jsonl', [claude('m1', '2026-12-20T10:00:00Z', u(10, 100, 1000, 50)), claude('m1', '2026-12-20T10:00:01Z', u(10, 100, 1000, 50)), claude('m2', '2026-12-20T18:00:00Z', u(5, 40, 500, 0))]);
    put('claude/proyek-a/sesi1-lanjutan.jsonl', [claude('m1', '2026-12-20T10:00:00Z', u(10, 100, 1000, 50)), claude('m3', '2026-12-21T01:00:00Z', u(1, 1, 1, 1), 'claude-uji-2')]);
    put('claude/proyek-a/subagents/anak.jsonl', [claude('m4', '2026-12-20T11:00:00Z', u(2, 3))]);
    put('codex/sessions/2026/12/20/rollout-a.jsonl', [turn('gpt-uji'), tokens('2026-12-20T03:00:00Z', 1000, 900, 20)]);
    // sesi yang sama masih tersisa di arsip: dihitung sekali, yang lebih lengkap
    put('codex/archived_sessions/rollout-a.jsonl', [turn('gpt-uji'), tokens('2026-12-20T03:00:00Z', 1000, 900, 20), tokens('2026-12-20T03:10:00Z', 1500, 1300, 25)]);
    const out = run();
    expect(out).toEqual([
      { day: '2026-12-20', rows: [
        { harness: 'claude', model: 'claude-uji-1', input: 12, output: 103, cache_read: 1000, cache_write: 50, requests: 2 },
        { harness: 'codex', model: 'gpt-uji', input: 200, output: 25, cache_read: 1300, cache_write: 0, requests: 2 },
      ] },
      { day: '2026-12-21', rows: [
        { harness: 'claude', model: 'claude-uji-1', input: 5, output: 40, cache_read: 500, cache_write: 0, requests: 1 },
        { harness: 'claude', model: 'claude-uji-2', input: 1, output: 1, cache_read: 1, cache_write: 1, requests: 1 },
      ] },
    ]);
    expect(JSON.stringify(out)).not.toContain(PRIVATE);
  });

  it('di luar jendela hari tidak ikut, dan folder yang tidak ada bukan error', () => {
    expect(run()).toEqual([]);
    put('claude/p/s.jsonl', [claude('lama', '2026-11-01T00:00:00Z', u(1, 1)), claude('baru', '2026-12-24T00:00:00Z', u(1, 1))]);
    expect(run(7).map((d: { day: string }) => d.day)).toEqual(['2026-12-24']);
  });
});

describe('usage di gateway', () => {
  let db: Db; let gw: ReturnType<typeof createApp>; let cookie = ''; let token = '';
  const day = (back = 0) => new Date(Date.now() + 7 * 3600_000 - back * 86_400_000).toISOString().slice(0, 10);
  const row = (extra: object = {}) => ({ harness: 'claude', model: 'claude-uji-1', input: 10, output: 20, cache_read: 300, cache_write: 4, requests: 2, ...extra });

  function deref(node: any): any { return node?.$ref ? node.$ref.slice(2).split('/').reduce((o: any, k: string) => o[k.replaceAll('~1', '/')], spec) : node; }
  async function api(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    else if (!opts.anon) { headers.cookie = cookie; headers['x-workspace'] = '1'; }
    const res = await gw.app.request(`/api/v1${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const data: any = await res.json();
    // Jawaban dicocokkan dengan kontrak yang diterbitkan.
    const op = spec.paths[`/api/v1${path.split('?')[0]}`]?.[method.toLowerCase()];
    expect(op, `${method} ${path} ada di kontrak`).toBeTruthy();
    const shape = deref(op.responses[String(res.status)] ?? (res.status >= 400 ? { $ref: '#/components/responses/Error' } : undefined));
    const validate = ajv.compile(JSON.parse(JSON.stringify(shape.content['application/json'].schema).replaceAll('"#/', '"spec#/')));
    expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
    return { status: res.status, data };
  }
  const send = (days: unknown, machine = 'Hostinger', t = token) => api('POST', '/usage', { token: t, body: { machine, days } });

  beforeAll(async () => {
    const admin = new pg.Client(Object.assign(new URL(base), { pathname: '/postgres' }).toString());
    await admin.connect();
    await admin.query(`drop database if exists ${DB_NAME} with (force)`);
    await admin.query(`create database ${DB_NAME}`);
    await admin.end();
    db = connect(Object.assign(new URL(base), { pathname: `/${DB_NAME}` }).toString());
    await migrate(db, fileURLToPath(new URL('../migrations', import.meta.url)));
  });
  afterAll(async () => { await db.end(); });
  beforeEach(async () => {
    await db.query('truncate usage_daily, activity, clients, owner_sessions cascade');
    gw = createApp({ db, ownerPassword: PASSWORD, secretsKey: Buffer.alloc(32, 7), secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: [] });
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    token = (await api('POST', '/clients', { body: { name: 'worker', scopes: ['tasks:work'] } })).data.token;
  });

  it('merangkum per hari, model, dan mesin, dan hari kosong tetap muncul', async () => {
    expect((await send([{ day: day(1), rows: [row(), row({ harness: 'codex', model: 'gpt-uji', output: 5 })] }, { day: day(), rows: [row({ output: 100 })] }])).data).toEqual({ days: 2, rows: 3 });
    await send([{ day: day(), rows: [row({ output: 7 })] }], 'Mike-PC');
    const { data } = await api('GET', '/usage?days=7');
    expect(data.totals).toEqual({ input: 40, output: 132, cache_read: 1200, cache_write: 16, requests: 8 });
    expect(data.by_day).toHaveLength(7);
    expect(data.by_day.map((d: any) => d.day)).toEqual([6, 5, 4, 3, 2, 1, 0].map(day));
    expect(data.by_day.at(-1)).toMatchObject({ output: 107, requests: 4 });
    expect(data.by_day[0]).toMatchObject({ output: 0, requests: 0 });
    expect(data.by_model.map((m: any) => [m.harness, m.model, m.output])).toEqual([['claude', 'claude-uji-1', 127], ['codex', 'gpt-uji', 5]]);
    expect(data.by_machine.map((m: any) => [m.machine, m.output])).toEqual([['Hostinger', 125], ['Mike-PC', 7]]);
  });

  it('kiriman ulang tidak menggandakan angka, dan hitungan yang lebih kecil tidak menimpa yang lengkap', async () => {
    const full = [{ day: day(), rows: [row({ output: 50, requests: 9 })] }];
    await send(full); await send(full);
    await send([{ day: day(), rows: [row({ output: 10, requests: 1 })] }]);
    expect((await api('GET', '/usage')).data.totals).toMatchObject({ output: 50, requests: 9 });
    await send([{ day: day(), rows: [row({ output: 60, requests: 11 }), row({ output: 55, requests: 10 })] }]);
    expect((await api('GET', '/usage')).data.totals).toMatchObject({ output: 60, requests: 11 });
  });

  it('jendela hari dipatuhi, tapi mesin yang lama diam tetap terlihat', async () => {
    await send([{ day: day(40), rows: [row()] }], 'Mesin-Lama');
    const { data } = await api('GET', '/usage?days=30');
    expect(data.totals.requests).toBe(0);
    expect(data.by_machine).toMatchObject([{ machine: 'Mesin-Lama', requests: 0 }]);
    expect((await api('GET', '/usage?days=60')).data.totals.requests).toBe(2);
    expect((await api('GET', '/usage?days=0')).status).toBe(400);
  });

  it('hanya token worker yang bisa mengirim, dan data aneh ditolak', async () => {
    const reader = (await api('POST', '/clients', { body: { name: 'pembaca', scopes: ['tasks:read'] } })).data.token;
    expect((await send([], 'X', reader)).status).toBe(403);
    expect((await api('POST', '/usage', { body: { machine: 'X', days: [] } })).status).toBe(403);
    expect((await api('GET', '/usage', { token: reader })).status).toBe(200);
    expect((await api('GET', '/usage', { token })).status).toBe(403);
    expect((await api('GET', '/usage', { anon: true })).status).toBe(401);
    for (const bad of [[{ day: '2026-13-40', rows: [] }], [{ day: day(), rows: [row({ output: -1 })] }], [{ day: day(), rows: [row({ harness: 'lain' })] }], [{ day: day(), rows: [row({ input: 1.5 })] }]]) expect((await send(bad)).status).toBe(400);
    expect((await send([], '../etc')).status).toBe(400);
    expect((await send([])).data).toEqual({ days: 0, rows: 0 });
  });

  it('dari log sampai rangkuman lewat HTTP asli', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ws-usage-http-'));
    mkdirSync(join(dir, 'p')); writeFileSync(join(dir, 'p/s.jsonl'), claude('m1', new Date().toISOString(), u(3, 30, 300, 1)));
    const server = serve({ fetch: gw.app.fetch, port: 0, hostname: '127.0.0.1' });
    try {
      await new Promise((r) => { if (server.listening) r(null); else server.once('listening', () => r(null)); });
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      expect(await push({ base: url, token, machine: 'Uji', claudeDir: dir, codexDirs: [] })).toBe(1);
      await expect(push({ base: url, token: 'salah', machine: 'Uji', claudeDir: dir, codexDirs: [] })).rejects.toThrow('HTTP 401');
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
    expect((await api('GET', '/usage')).data.by_model).toEqual([{ harness: 'claude', model: 'claude-uji-1', input: 3, output: 30, cache_read: 300, cache_write: 1, requests: 1 }]);
  });
});
