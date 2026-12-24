import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { connect, migrate, type Db } from '../src/db.js';
import { createMemory } from '../src/memory.js';
import { loadManifests } from '../src/modules.js';

// Database sendiri, supaya tidak bentrok dengan gateway.test.ts yang jalan paralel.
const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test');
const DB_NAME = 'workspace_memory_test';
// fileURLToPath, bukan .pathname: di Windows pathname jadi "/C:/..." dan file tidak ketemu.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const PASSWORD = 'dummy-owner-password';
const SECRET_QUERY = 'pertanyaan-rahasia-unik-123';
const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
const ajv = new Ajv2020({ strict: false });
(addFormats as unknown as (a: unknown) => void)(ajv);
ajv.addSchema({ $id: 'spec', ...spec });

// --- Hindsight palsu -------------------------------------------------------------------------------------------
type Seen = { method: string; url: string; body: any };
const seen: Seen[] = [];
const shared: any[] = [];
const fake = { retainFail: false, listDelayMs: 0, recallDelayMs: 0, recallStatus: 200, statsFail: false, redirect: false };
let server: Server; let fakeUrl = '';
const BANKS = [{ bank_id: 'relyon', name: 'relyon', fact_count: 3 }, { bank_id: 'UniBank - Relyon', name: 'UniBank - Relyon', fact_count: 0 }];

const readBody = (req: IncomingMessage) => new Promise<string>((resolve) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => resolve(s)); });
function startFake(): Promise<void> {
  server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const url = req.url ?? '';
    seen.push({ method: req.method ?? '', url, body: raw ? JSON.parse(raw) : undefined });
    const json = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    const path = url.split('?')[0]!;
    if (fake.redirect) { res.writeHead(302, { location: 'http://127.0.0.1:1/dilarang' }); return res.end(); }
    if (path === '/health') return json(200, { status: 'healthy' });
    if (path === '/v1/default/banks') return json(200, { banks: BANKS, total: BANKS.length, limit: 100, offset: 0 });
    // Potret bank, sumber, dan potongan dokumen
    const fact = (id: string, text: string, extra: object = {}) => ({ id, text, fact_type: 'world', state: 'valid', tags: ['projects'], entities: 'Workspace', document_id: `dok/${id}.md`, mentioned_at: null, source_memory_ids: [], ...extra });
    const FACTS = [fact('a1', 'Backup database Workspace disimpan selama 14 hari'), fact('a2', 'Backup database Workspace disimpan selama 30 hari'), fact('p1', 'Password dapur rumah Mike diganti selama 3 hari', { tags: ['private-context'] }), fact('p2', 'Password dapur rumah Mike diganti selama 9 hari', { tags: ['private-context'] }), fact('o1', 'Kesimpulan', { fact_type: 'observation', document_id: null, source_memory_ids: ['a1', 'a2'] }), fact('x1', 'Sudah tidak berlaku', { state: 'invalidated' })];
    if (path === '/v1/default/banks/relyon/memories/list') { const o = Number(new URL(url, 'http://x').searchParams.get('offset')); return json(200, { items: FACTS.slice(o, o + 4), total: FACTS.length }); }
    if (path === '/v1/default/banks/relyon/memories/a1') return json(200, { id: 'a1', chunk_id: 'c2' });
    if (path === '/v1/default/banks/relyon/documents/dok%2Fa1.md/chunks') return json(200, { items: [{ chunk_id: 'c1', chunk_text: 'lain' }, { chunk_id: 'c2', chunk_text: 'Paragraf asli soal backup' }] });
    // Bank bersama: simpan, daftar, dan hapus sungguhan di memori tes.
    if (path === '/v1/default/banks/bersama/memories' && req.method === 'POST') {
      if (fake.retainFail) return json(500, { detail: 'RAHASIA-DARI-UPSTREAM' });
      for (const i of JSON.parse(raw).items) shared.push(fact(`s${shared.length}`, i.content, { tags: i.tags, document_id: i.document_id }));
      return json(200, { success: true, bank_id: 'bersama', items_count: 1, async: false });
    }
    if (path === '/v1/default/banks/bersama/memories/list') { if (fake.listDelayMs) await new Promise((r) => setTimeout(r, fake.listDelayMs)); return json(200, { items: shared, total: shared.length }); }
    if (path.startsWith('/v1/default/banks/bersama/documents/') && req.method === 'DELETE') { const id = decodeURIComponent(path.split('/').at(-1)!); shared.splice(0, shared.length, ...shared.filter((f) => f.document_id !== id)); return json(200, { success: true }); }
    const m = /^\/v1\/default\/banks\/([^/]+)\/(stats|tags|memories\/recall)$/.exec(path);
    if (!m) return json(404, { detail: 'tidak ada' });
    const bank = decodeURIComponent(m[1]!);
    if (!BANKS.some((b) => b.bank_id === bank)) return json(404, { detail: 'bank tidak ada' });
    if (m[2] === 'stats') {
      if (fake.statsFail && bank !== 'relyon') return json(500, { detail: 'stats rusak' });
      return json(200, { bank_id: bank, total_nodes: 1054, total_documents: 73, total_observations: 224, pending_operations: 1, failed_operations: 52, pending_consolidation: 563, failed_consolidation: 24, last_memory_write_at: '2026-12-22T09:25:01Z' });
    }
    if (m[2] === 'tags') return json(200, { items: [{ tag: 'projects', count: 158 }, { tag: 'zebra', count: 5 }, { tag: 'apel', count: 5 }, { tag: 'technical', count: 74 }, { tag: 7, count: 'rusak' }], total: 5, limit: 100, offset: 0 });
    if (fake.recallStatus !== 200) return json(fake.recallStatus, { detail: 'RAHASIA-DARI-UPSTREAM: potongan memory pribadi' });
    setTimeout(() => json(200, {
      results: [
        { id: 'm1', text: 'Deploy lewat bin/deploy-core.sh', type: 'world', tags: ['projects', 'technical'], context: 'catatan', document_id: 'd1', occurred_start: null, mentioned_at: '2026-12-20T10:00:00Z', scores: { rerank: 0.9 }, source_fact_ids: ['x'], metadata: { rahasia: true } },
        { id: 'm2', text: 'Tanpa tag', type: null, tags: null },
        { text: 'tanpa id, dibuang' },
      ],
      entities: null, trace: null,
    }), fake.recallDelayMs);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => { fakeUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`; resolve(); }));
}
const calls = (re: RegExp) => seen.filter((s) => re.test(s.url));

beforeAll(startFake);
afterAll(() => { server.close(); });
beforeEach(() => { seen.length = 0; shared.length = 0; Object.assign(fake, { retainFail: false, listDelayMs: 0, recallDelayMs: 0, recallStatus: 200, statsFail: false, redirect: false }); });

// --- klien Hindsight -------------------------------------------------------------------------------------------
describe('klien Hindsight', () => {
  const entries: any[] = [];
  const log = { write: async (e: any) => { entries.push(e); } };
  const make = (extra: object = {}) => createMemory({ baseUrl: fakeUrl, ...extra }, log);
  beforeEach(() => { entries.length = 0; });

  it('menampilkan bank dengan statistiknya, dan bank yang statistiknya gagal tetap tampil', async () => {
    fake.statsFail = true;
    const banks = await make().banks();
    expect(banks).toHaveLength(2);
    expect(banks[0]).toMatchObject({ id: 'relyon', facts: 1054, documents: 73, observations: 224, failed_operations: 52, pending_consolidation: 563, failed_consolidation: 24 });
    expect(banks[1]).toMatchObject({ id: 'UniBank - Relyon', facts: 0, documents: null, failed_operations: null });
  });

  it('tag urut dari terbanyak, entri rusak dibuang, dan nama bank dengan spasi di-encode', async () => {
    const tags = await make().tags('UniBank - Relyon');
    expect(tags.map((t) => t.tag)).toEqual(['projects', 'technical', 'apel', 'zebra']);
    expect(seen.at(-1)?.url).toBe('/v1/default/banks/UniBank%20-%20Relyon/tags?limit=100');
  });

  it('pencarian memakai tag strict dan budget low, hanya meneruskan field yang diperlukan, dan tidak mencatat pertanyaannya', async () => {
    const out = await make().search('relyon', { query: SECRET_QUERY, tags: ['projects', 'technical'], match: 'all' }, 'mike');
    expect(seen.at(-1)?.body).toMatchObject({ query: SECRET_QUERY, tags: ['projects', 'technical'], tags_match: 'all_strict', budget: 'low' });
    expect(out.results).toHaveLength(2);
    expect(out.results[0]).toEqual({ id: 'm1', text: 'Deploy lewat bin/deploy-core.sh', type: 'world', tags: ['projects', 'technical'], context: 'catatan', document_id: 'd1', occurred_start: null, mentioned_at: '2026-12-20T10:00:00Z' });
    expect(out.results[1]).toMatchObject({ id: 'm2', type: null, tags: [] });
    expect(JSON.stringify(out)).not.toContain('rahasia');
    await make().search('relyon', { query: SECRET_QUERY, tags: ['projects'], match: 'any' }, 'mike');
    expect(seen.at(-1)?.body.tags_match).toBe('any_strict');
    expect(entries.map((e) => e.action)).toEqual(['memory.search', 'memory.search']);
    expect(JSON.stringify(entries)).not.toContain(SECRET_QUERY);
    expect(entries[0].detail).toContain('projects, technical');
  });

  it('menolak pencarian tanpa tag, pertanyaan kosong, tag kebanyakan, dan ID bank yang bisa keluar jalur', async () => {
    const mem = make();
    const bad = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: 'bad_request' });
    await bad(mem.search('relyon', { query: 'x', tags: [], match: 'any' }, 'mike'));
    await bad(mem.search('relyon', { query: '   ', tags: ['a'], match: 'any' }, 'mike'));
    await bad(mem.search('relyon', { query: 'x', tags: Array.from({ length: 11 }, (_, i) => `t${i}`), match: 'any' }, 'mike'));
    for (const id of ['..', '.', '../x', 'a/b', '', ' spasi-di-depan', 'x'.repeat(101)]) {
      await bad(mem.tags(id)); await bad(mem.search(id, { query: 'x', tags: ['a'], match: 'any' }, 'mike'));
    }
    expect(seen).toHaveLength(0);
  });

  it('bank yang tidak ada menjadi not_found', async () => {
    await expect(make().tags('tidak-ada')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('error dari Hindsight tidak diteruskan apa adanya dan dicatat sebagai error', async () => {
    fake.recallStatus = 500;
    const err = await make().search('relyon', { query: 'x', tags: ['projects'], match: 'any' }, 'mike').catch((e) => e);
    expect(err).toMatchObject({ code: 'unavailable', status: 503 });
    expect(err.message).toBe('Hindsight menjawab HTTP 500.');
    expect(err.message).not.toContain('RAHASIA');
    expect(entries.at(-1)).toMatchObject({ action: 'memory.search', outcome: 'error' });
  });

  it('pencarian yang terlalu lama dihentikan dengan pesan jelas, dan pencarian berikutnya tetap bisa', async () => {
    fake.recallDelayMs = 1000;
    const mem = make({ searchTimeoutMs: 150 });
    await expect(mem.search('relyon', { query: 'x', tags: ['projects'], match: 'any' }, 'mike')).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('tidak menjawab') });
    fake.recallDelayMs = 0;
    await expect(mem.search('relyon', { query: 'x', tags: ['projects'], match: 'any' }, 'mike')).resolves.toHaveProperty('results');
  });

  it('hanya satu pencarian berjalan sekali waktu', async () => {
    fake.recallDelayMs = 300;
    const mem = make();
    const first = mem.search('relyon', { query: 'x', tags: ['projects'], match: 'any' }, 'mike');
    await expect(mem.search('relyon', { query: 'y', tags: ['projects'], match: 'any' }, 'mike')).rejects.toMatchObject({ code: 'rate_limited' });
    await first;
    fake.recallDelayMs = 0;
    await expect(mem.search('relyon', { query: 'z', tags: ['projects'], match: 'any' }, 'mike')).resolves.toHaveProperty('results');
  });

  it('tidak mengikuti redirect, dan tanpa HINDSIGHT_URL memberi petunjuk yang jelas', async () => {
    fake.redirect = true;
    await expect(make().banks()).rejects.toMatchObject({ code: 'unavailable' });
    await expect(createMemory({}, log).banks()).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('HINDSIGHT_URL') });
    await expect(createMemory({ baseUrl: '  ' }, log).banks()).rejects.toMatchObject({ code: 'unavailable' });
  });
});

// --- API lewat gateway ------------------------------------------------------------------------------------------
describe('API memory', () => {
  let db: Db; let gw: ReturnType<typeof createApp>; let cookie = '';

  function deref(node: any): any { return node?.$ref ? node.$ref.slice(2).split('/').reduce((o: any, k: string) => o[k.replaceAll('~1', '/')], spec) : node; }
  /** Setiap respons dicek terhadap kontrak yang dipublikasikan. */
  function conform(method: string, path: string, status: number, data: unknown) {
    const clean = path.split('?')[0]!;
    const key = Object.keys(spec.paths).find((p) => new RegExp(`^${p.replace(/\{\w+\}/g, '[^/]+')}$`).test(clean));
    expect(key, `${path} ada di kontrak`).toBeTruthy();
    const op = spec.paths[key!][method.toLowerCase()];
    expect(op, `${method} ${key} ada di kontrak`).toBeTruthy();
    const res = deref(op.responses[String(status)] ?? (status >= 400 ? { $ref: '#/components/responses/Error' } : undefined));
    expect(res, `${method} ${key} HTTP ${status} ada di kontrak`).toBeTruthy();
    const validate = ajv.compile(JSON.parse(JSON.stringify(res.content['application/json'].schema).replaceAll('"#/', '"spec#/')));
    expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
  }
  async function api(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    else if (!opts.anon) { headers.cookie = cookie; headers['x-workspace'] = '1'; }
    const res = await gw.app.request(`/api/v1${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const data: any = await res.json();
    conform(method, `/api/v1${path}`, res.status, data);
    return { status: res.status, data };
  }
  const build = async (env: NodeJS.ProcessEnv) => createApp({ db, ownerPassword: PASSWORD, secretsKey: Buffer.alloc(32, 7), secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: await loadManifests(`${root}integrations`), env });
  async function login() {
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  }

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
    await db.query('truncate activity, clients, owner_sessions cascade');
    gw = await build({ HINDSIGHT_URL: fakeUrl, MEMORY_HEALTH_URL: `${fakeUrl}/health` });
    await login();
  });

  it('pemilik melihat bank, tag, dan hasil pencarian, semuanya sesuai kontrak', async () => {
    const banks = await api('GET', '/memory/banks');
    expect(banks.status).toBe(200);
    expect(banks.data.banks.map((b: any) => b.id)).toEqual(['relyon', 'UniBank - Relyon']);

    const tags = await api('GET', `/memory/banks/${encodeURIComponent('UniBank - Relyon')}/tags`);
    expect(tags.status).toBe(200);
    expect(tags.data.tags[0]).toEqual({ tag: 'projects', count: 158 });

    const found = await api('POST', '/memory/banks/relyon/search', { body: { query: SECRET_QUERY, tags: ['projects'] } });
    expect(found.status).toBe(200);
    expect(found.data.results[0].id).toBe('m1');
    expect(seen.at(-1)?.body.tags_match).toBe('any_strict');
  });

  it('hanya pemilik: client dengan semua scope dan permintaan tanpa login ditolak, dan Hindsight tidak dihubungi', async () => {
    const made = await api('POST', '/clients', { body: { name: 'kuat', scopes: ['tasks:read', 'tasks:write', 'tasks:work', 'modules:read', 'activity:read', 'secrets:request', 'machines:read', 'library:read'] } });
    const token = made.data.token as string;
    seen.length = 0;
    for (const [method, path, body] of [['GET', '/memory/banks'], ['GET', '/memory/banks/relyon/tags'], ['POST', '/memory/banks/relyon/search', { query: 'x', tags: ['projects'] }]] as const) {
      expect((await api(method, path, { token, body })).status, `${method} ${path} dengan token`).toBe(403);
      expect((await api(method, path, { anon: true, body })).status, `${method} ${path} anonim`).toBe(401);
    }
    expect(seen).toHaveLength(0);
  });

  it('pencarian wajib punya tag dan pertanyaan, dan nilai yang salah ditolak sebelum menyentuh Hindsight', async () => {
    for (const body of [{ query: 'x' }, { query: 'x', tags: [] }, { tags: ['a'] }, { query: '  ', tags: ['a'] }, { query: 'x', tags: ['a'], match: 'exact' }, { query: 'x', tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }]) {
      const res = await api('POST', '/memory/banks/relyon/search', { body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await api('POST', '/memory/banks/..%2Fetc/search', { body: { query: 'x', tags: ['a'] } })).status).toBe(400);
    expect(calls(/recall/)).toHaveLength(0);
  });

  it('pencarian tercatat di activity tanpa teks pertanyaannya', async () => {
    await api('POST', '/memory/banks/relyon/search', { body: { query: SECRET_QUERY, tags: ['projects', 'technical'], match: 'all' } });
    const log = await api('GET', '/activity');
    const row = log.data.activity.find((a: any) => a.action === 'memory.search');
    expect(row, 'ada entri memory.search').toBeTruthy();
    expect(row).toMatchObject({ actor: 'mike', target: 'relyon', outcome: 'ok' });
    expect(row.detail).toContain('projects, technical');
    expect(JSON.stringify(log.data)).not.toContain(SECRET_QUERY);
  });

  it('pencarian kata, sumber, dan graf dibaca dari potret, tanpa menulis ke Hindsight', async () => {
    const found = (await api('GET', '/memory/banks/relyon/find?q=backup%2014')).data.results;
    expect(found.map((f: any) => f.id)).toEqual(['a1']);
    expect((await api('GET', '/memory/banks/relyon/find?q=berlaku')).data.results).toEqual([]);
    expect((await api('GET', '/memory/banks/relyon/memories/a1/source')).data).toMatchObject({ excerpt: 'Paragraf asli soal backup', from: [] });
    expect((await api('GET', '/memory/banks/relyon/memories/o1/source')).data).toMatchObject({ excerpt: null, from: [{ id: 'a1' }, { id: 'a2' }] });
    expect((await api('GET', '/memory/banks/relyon/memories/zz/source')).status).toBe(404);
    expect((await api('GET', '/memory/banks/relyon/graph')).data.edges).toMatchObject([{ from: 'note:dok/a1.md', to: 'note:dok/a2.md', evidence: [{ memory_id: 'o1' }] }]);
    expect(seen.every((x) => x.method === 'GET')).toBe(true);
    // satu potret dipakai bersama: dua halaman daftar, bukan dua kali per permintaan
    expect(calls(/memories\/list/)).toHaveLength(2);
  });

  it('drift: agent menilai pasangan yang tidak privat, dan keputusan Mike menang', async () => {
    await db.query('truncate tasks, drift_verdicts cascade');
    const D = '/memory/banks/relyon/drift';
    const first = (await api('GET', D)).data;
    expect(first.pairs.map((x: any) => [x.key, x.private]).sort()).toEqual([['a1|a2', false], ['p1|p2', true]]);
    const sent = (await api('POST', `${D}/judge`)).data;
    expect(sent.check.status).toBe('queued');
    expect((await api('POST', `${D}/judge`)).status).toBe(409);
    const token = (await api('POST', '/clients', { body: { name: 'worker', scopes: ['tasks:work'] } })).data.token;
    const { task } = (await api('POST', '/worker/claim', { token })).data;
    expect(task.body).toContain('30 hari'); expect(task.body).not.toContain('dapur');
    await api('POST', `/tasks/${task.id}/report`, { token, body: { status: 'completed', result: '```json\n{"verdicts":[{"n":1,"verdict":"conflict","reason":"Lama simpannya beda."},{"n":9,"verdict":"ok"}]}\n```' } });
    const by = async (key: string) => (await api('GET', D)).data.pairs.find((x: any) => x.key === key).verdict;
    expect(await by('a1|a2')).toEqual({ verdict: 'conflict', reason: 'Lama simpannya beda.', by: 'worker' });
    expect(await by('p1|p2')).toBeNull();
    expect((await api('POST', `${D}/judge`)).status).toBe(409); // tinggal yang privat
    await api('POST', `${D}/verdict`, { body: { key: 'a1|a2', verdict: 'ok' } });
    expect(await by('a1|a2')).toEqual({ verdict: 'ok', reason: '', by: 'mike' });
    expect((await api('POST', `${D}/verdict`, { body: { key: 'x|y', verdict: 'ok' } })).status).toBe(404);
  });

  it('graf, drift, dan sumber juga hanya untuk pemilik', async () => {
    const token = (await api('POST', '/clients', { body: { name: 'baca', scopes: ['tasks:read', 'tasks:write', 'tasks:work'] } })).data.token;
    for (const [m, x] of [['GET', 'find?q=backup'], ['GET', 'memories/a1/source'], ['GET', 'graph'], ['GET', 'drift'], ['POST', 'drift/judge']] as const) expect((await api(m, `/memory/banks/relyon/${x}`, { token })).status, x).toBe(403);
  });

  describe('memory bersama', () => {
    let work = '';
    const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('tidak tercapai'); };
    const saves = async () => (await api('GET', '/memory/saves')).data.saves;
    const claim = async (title: string, body: string, project?: string) => { await api('POST', '/tasks', { body: { title, body, ...(project && { project }) } }); return (await api('POST', '/worker/claim', { token: work })).data; };
    const finish = (id: string, result: string, agent: string) => api('POST', `/tasks/${id}/report`, { token: work, body: { status: 'completed', result, agent } });
    beforeEach(async () => {
      gw = await build({ HINDSIGHT_URL: fakeUrl, MEMORY_BANK: 'bersama' }); await login();
      await db.query('truncate tasks, memory_saves, clients cascade');
      work = (await api('POST', '/clients', { body: { name: 'worker', scopes: ['tasks:work'] } })).data.token;
    });

    it('catatan dari Codex ditemukan Claude Code, dengan harness, project, dan sumbernya', async () => {
      const a = await claim('Pilih antrean', 'Bandingkan dua pilihan', 'demo');
      expect(a.memory).toContain('INGAT keputusan:');
      await finish(a.task.id, 'INGAT keputusan: Antrean pesanan toko memakai Postgres, bukan Redis\nSelesai.', 'codex');
      await until(async () => (await saves()).length === 1);
      expect((await saves())[0]).toMatchObject({ by: 'codex', project: 'demo', kind: 'keputusan', status: 'saved', task_id: a.task.id, text: 'Antrean pesanan toko memakai Postgres, bukan Redis' });
      expect(shared[0].tags).toEqual(['demo', 'project:demo', 'agent:codex', 'kind:keputusan', 'source:workspace']);
      const b = await claim('Tambah antrean pesanan', 'Buat worker untuk pesanan toko', 'demo');
      expect(b.memory).toContain('Antrean pesanan toko memakai Postgres, bukan Redis (sumber: codex, workspace/demo/');
      // Isi memory tidak ikut tersimpan di task, yang bisa dibaca client lain.
      expect(JSON.stringify((await api('GET', `/tasks/${b.task.id}`)).data)).not.toContain('Redis');
    });

    it('secret palsu ditolak: tidak sampai ke Hindsight, dan isinya tidak tercatat di riwayat atau activity', async () => {
      const value = `kucing${987654}`;
      const { task } = await claim('Cek server', 'x', 'demo');
      await finish(task.id, `INGAT fakta: Password server demo adalah ${value}\nINGAT fakta: Server demo memakai Debian 12\nSelesai`, 'claude');
      await until(async () => (await saves()).length === 2);
      expect((await saves()).map((s: any) => [s.status, s.reason]).sort()).toEqual([['rejected', 'Mirip secret'], ['saved', '']]);
      expect(JSON.stringify(seen)).not.toContain(value);
      expect(JSON.stringify(await saves())).not.toContain(value);
      expect(JSON.stringify((await api('GET', '/activity')).data.activity.filter((x: any) => x.action.startsWith('memory.')))).not.toContain(value);
    });

    it('task tanpa project tidak menyimpan apa pun, dan yang sama tidak disimpan dua kali', async () => {
      const { task, memory } = await claim('Tanya', 'x');
      expect(memory).toBeNull();
      await finish(task.id, 'INGAT fakta: Kantor demo punya dua lantai', 'claude');
      const again = { project: 'demo', kind: 'fakta', text: 'Kantor demo punya dua lantai' };
      expect((await api('POST', '/memory/notes', { body: again })).status).toBe(201);
      expect((await api('POST', '/memory/notes', { body: again })).status).toBe(400);
      expect(shared).toHaveLength(1);
    });

    it('Hindsight yang gagal atau lambat tidak menahan task', async () => {
      fake.retainFail = true;
      const { task } = await claim('Satu', 'x', 'demo');
      expect((await finish(task.id, 'INGAT fakta: Server demo memakai Debian 12', 'claude')).data.status).toBe('completed');
      await until(async () => (await saves()).length === 1);
      expect((await saves())[0]).toMatchObject({ status: 'failed', reason: 'Hindsight tidak bisa menyimpan' });
      gw = await build({ HINDSIGHT_URL: fakeUrl, MEMORY_BANK: 'bersama' }); await login();
      fake.listDelayMs = 6000;
      const started = Date.now();
      expect((await claim('Dua', 'x', 'demo')).task.title).toBe('Dua');
      expect(Date.now() - started).toBeLessThan(5000);
    }, 15_000);

    it('scope dipisah, client hanya melihat yang boleh dibagi, dan hanya pemilik yang menghapus', async () => {
      const make = async (name: string, scopes: string[]) => (await api('POST', '/clients', { body: { name, scopes } })).data.token;
      const [read, write] = [await make('pembaca', ['memory:read']), await make('codex-pc', ['memory:write'])];
      const note = { project: 'demo', kind: 'fakta', text: 'Server demo memakai Debian 12' };
      expect((await api('POST', '/memory/notes', { token: read, body: note })).status).toBe(403);
      expect((await api('POST', '/memory/notes', { token: write, body: note })).status).toBe(201);
      expect((await api('GET', '/memory/notes?q=debian', { token: write })).status).toBe(403);
      shared.push({ ...shared[0], id: 'p', text: 'Debian di rumah', tags: ['private-context'], document_id: 'p' }, { ...shared[0], id: 'e', text: 'Debian milik budi@contoh.test', document_id: 'e' });
      const found = (await api('GET', '/memory/notes?q=debian&project=demo', { token: read })).data.notes;
      expect(found).toMatchObject([{ text: note.text, project: 'demo', agent: 'codex-pc' }]);
      const id = (await saves())[0].id;
      for (const token of [read, write, work]) { expect((await api('GET', '/memory/saves', { token })).status).toBe(403); expect((await api('DELETE', `/memory/saves/${id}`, { token })).status).toBe(403); }
      expect((await api('DELETE', `/memory/saves/${id}`)).status).toBe(200);
      expect((await saves())[0]).toMatchObject({ status: 'deleted', text: null });
      expect(shared.some((f) => f.text === note.text)).toBe(false);
    });
  });

  it('bank yang tidak ada menjadi 404, dan Hindsight yang mati atau belum dihubungkan menjadi 503 yang jelas', async () => {
    expect((await api('GET', '/memory/banks/tidak-ada/tags')).status).toBe(404);

    fake.recallStatus = 500;
    const down = await api('POST', '/memory/banks/relyon/search', { body: { query: 'x', tags: ['projects'] } });
    expect(down.status).toBe(503);
    expect(down.data.error).toMatchObject({ code: 'unavailable', message: 'Hindsight menjawab HTTP 500.' });
    expect(JSON.stringify(down.data)).not.toContain('RAHASIA');

    gw = await build({});
    await login();
    const unset = await api('GET', '/memory/banks');
    expect(unset.status).toBe(503);
    expect(unset.data.error.message).toContain('HINDSIGHT_URL');
  });
});
