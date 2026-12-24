import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { buildBlueprint, type BlueprintInput } from '../src/blueprint.js';
import { judgeConnections } from '../src/connections.js';
import { connect, migrate, type Db } from '../src/db.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
const ajv = new Ajv2020({ strict: false }); (addFormats as unknown as (a: unknown) => void)(ajv); ajv.addSchema({ $id: 'spec', ...spec });
const contract = ajv.compile({ $ref: 'spec#/components/schemas/Blueprint' });
const M = '22222222-2222-4222-8222-222222222222'; const now = new Date('2026-12-24T05:00:00Z');
const mod = (id: string, menu: string, provider: string, status: 'online' | 'offline' = 'online') => ({ id, menu, provider, status, message: null, note: '', checked_at: now });
const build = (over: Partial<BlueprintInput> = {}) => {
  const out = buildBlueprint({
    connections: judgeConnections({ secrets: [], modules: [], sessions: [{ harness: 'claude', state: 'idle', last_output: '', seen_at: now }], machines: [{ id: M, name: 'server-uji', status: 'online', message: null, checked_at: now }] } as never),
    modules: [mod('worker', 'agent-worker', 'Agent uji')], sessions: [{ worker: 'bridge-uji', harness: 'claude', state: 'idle' }], clients: [], telegram: { token: false, connected: false, error: null },
    work: [], deployments: [], automations: [], secrets: [], ...over,
  });
  expect(contract(JSON.parse(JSON.stringify(out))), ajv.errorsText(contract.errors)).toBe(true);
  const ids = new Set(out.nodes.map((n) => n.id));
  expect(ids.size).toBe(out.nodes.length);
  for (const e of out.edges) expect(ids.has(e.from) && ids.has(e.to), `${e.from} > ${e.to}`).toBe(true);
  return out;
};
const line = (o: ReturnType<typeof build>, from: string, to: string) => o.edges.find((e) => e.from === from && e.to === to)?.reason;

describe('penyusun Blueprint', () => {
  it('modul baru langsung muncul dengan garisnya, tanpa mengubah apa pun yang lain', () => {
    const before = build(); const after = build({ modules: [mod('worker', 'agent-worker', 'Agent uji'), mod('baru', 'library', 'Modul baru', 'offline')] });
    expect(after.nodes.filter((n) => !before.nodes.some((b) => b.id === n.id))).toMatchObject([{ id: 'module:baru', label: 'Modul baru', status: 'disconnected' }]);
    expect(line(after, 'workspace', 'module:baru')).toBe('Menu library');
  });
  it('garis hanya dari yang tercatat: bridge ke agent, agent ke project, server ke hasil deploy', () => {
    const o = build({ work: [{ project: 'demo', agent: 'claude', n: 3 }, { project: 'demo', agent: null, n: 1 }], secrets: [{ project: 'demo', n: 2 }], deployments: [{ project: 'demo', machine_id: M, domain: 'demo.contoh.test', status: 'completed' }, { project: 'gagal', machine_id: M, domain: null, status: 'failed' }] });
    expect(line(o, 'module:worker', 'agent:claude')).toBe('Dilaporkan bridge bridge-uji');
    expect(line(o, 'module:worker', 'agent:codex')).toBeUndefined();
    expect(line(o, 'agent:claude', 'project:demo')).toBe('3 task');
    expect(line(o, 'workspace', 'project:demo')).toBe('2 secret, 1 task');
    expect(line(o, `machine:${M}`, 'project:demo')).toBe('Deploy ke demo.contoh.test');
    expect(line(o, `machine:${M}`, 'project:gagal')).toBeUndefined();
    expect(o.nodes.find((n) => n.id === 'project:demo')!.detail).toBe('4 task, 2 secret, demo.contoh.test');
    // Server tidak ditebak sebagai tempat agent berjalan.
    expect(o.edges.some((e) => e.from === `machine:${M}` && e.to.startsWith('agent:'))).toBe(false);
  });
  it('jadwal dan alur mengarah ke agent dan project-nya, dan yang ujungnya tidak ada dilewati', () => {
    const o = build({ automations: [{ id: 'j1', kind: 'schedule', name: 'Cek pagi', project: 'demo', agents: ['claude'], enabled: false }, { id: 'a1', kind: 'workflow', name: 'Rilis', project: null, agents: ['tidak-ada'], enabled: true }] });
    expect(line(o, 'schedule:j1', 'agent:claude')).toBeDefined(); expect(line(o, 'schedule:j1', 'project:demo')).toBeDefined();
    expect(o.nodes.find((n) => n.id === 'schedule:j1')!.status).toBe('disabled');
    expect(o.edges.filter((e) => e.from === 'workflow:a1').map((e) => e.to)).toEqual(['workspace']);
  });
  it('tempat token layanan bukan project, dan yang tidak ditampilkan dihitung', () => {
    const o = build({ secrets: [{ project: 'integrasi', n: 2 }, ...Array.from({ length: 45 }, (_, i) => ({ project: `p${i}`, n: 1 }))] });
    expect(o.nodes.some((n) => n.id === 'project:integrasi')).toBe(false);
    expect(o.nodes.filter((n) => n.kind === 'project')).toHaveLength(40); expect(o.hidden).toBe(5);
  });
});

describe('Blueprint lewat gateway', () => {
  const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test');
  const NAME = 'workspace_blueprint_test'; let db: Db; let cookie = '';
  const manifest = (id: string, provider: string) => ({ id, menu: 'library', provider, version: null, capabilities: [], healthUrlEnv: null, openUrlEnv: null, note: 'uji' });
  const make = (manifests: unknown[]) => createApp({ db, ownerPassword: 'dummy-owner-password', secretsKey: Buffer.alloc(32, 7), secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: manifests as never, env: {} });
  let gw: ReturnType<typeof make>;
  const api = async (method: string, path: string, body?: unknown, token?: string) => { const res = await gw.app.request(`/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : { cookie, 'x-workspace': '1' }) }, ...(body !== undefined && { body: JSON.stringify(body) }) }); return { status: res.status, data: (await res.json()) as any }; };
  beforeAll(async () => {
    const admin = new pg.Client(Object.assign(new URL(base), { pathname: '/postgres' }).toString());
    await admin.connect(); await admin.query(`drop database if exists ${NAME} with (force)`); await admin.query(`create database ${NAME}`); await admin.end();
    db = connect(Object.assign(new URL(base), { pathname: `/${NAME}` }).toString());
    await migrate(db, fileURLToPath(new URL('../migrations', import.meta.url)));
    gw = make([manifest('satu', 'Modul satu')]);
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'dummy-owner-password' }) });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  });
  afterAll(async () => { await db.end(); });

  it('membaca data asli tanpa nilai secret, dan hanya untuk pemilik', async () => {
    const client = (await api('POST', '/clients', { name: 'harness-uji', scopes: ['tasks:read'] })).data.token;
    expect((await api('GET', '/blueprint', undefined, client)).status).toBe(403);
    expect((await api('POST', '/secrets', { project: 'toko', name: 'KUNCI', kind: 'token', value: 'NILAI-PALSU-123' })).status).toBeLessThan(300);
    expect((await api('POST', '/tasks', { title: 'JUDUL-TASK', project: 'toko' })).status).toBeLessThan(300);
    const r = await api('GET', '/blueprint'); expect(r.status).toBe(200);
    expect(contract(r.data), ajv.errorsText(contract.errors)).toBe(true);
    expect(r.data.nodes.map((n: any) => n.id)).toEqual(expect.arrayContaining(['workspace', 'module:satu', 'client:harness-uji', 'project:toko', 'service:telegram']));
    expect(r.data.edges).toContainEqual({ from: 'workspace', to: 'project:toko', reason: '1 secret, 1 task' });
    expect(JSON.stringify(r.data)).not.toMatch(/NILAI-PALSU|KUNCI|JUDUL-TASK/); expect(JSON.stringify(r.data)).not.toContain(client);
  });
  it('manifest baru terlihat setelah gateway dinyalakan dengan modul itu', async () => {
    gw = make([manifest('satu', 'Modul satu'), manifest('dua', 'Modul dua')]);
    const { data } = await api('GET', '/blueprint');
    expect(data.nodes.find((n: any) => n.id === 'module:dua')).toMatchObject({ label: 'Modul dua', kind: 'module' });
    expect(data.edges.some((e: any) => e.to === 'module:dua')).toBe(true);
  });
});
