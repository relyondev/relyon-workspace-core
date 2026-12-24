import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { connect, migrate, type Db } from '../src/db.js';
import { linksIn, parseLink } from '../src/pages.js';

const W = '11111111-1111-4111-8111-111111111111';
const L = (id: string, title = '') => `[${title}](/workspace/${W}/${id})`;

describe('tautan Note', () => {
  it('hanya alamat halaman di Note sendiri yang diterima', () => {
    expect(parseLink(` https://note.test/workspace/${W}/induk_1-x?mode=page#a `, 'https://note.test')).toEqual({ workspace_id: W, root_id: 'induk_1-x' });
    for (const bad of ['', 'abc', `https://jahat.test/workspace/${W}/x`, `http://note.test/workspace/${W}/x`, `https://note.test@jahat.test/workspace/${W}/x`, `https://note.test/workspace/${W}`, `https://note.test/workspace/${W}/all`, 'https://note.test/workspace/bukan-uuid/x', `https://note.test/workspace/${W}/a/b`, `https://note.test/workspace/${W}/a%2Fb`]) expect(() => parseLink(bad, 'https://note.test'), bad).toThrow();
  });
  it('membaca tautan halaman seperti yang dikirim AFFiNE, termasuk tanpa judul', () => {
    expect(linksIn(`Lihat ${L('a_1')} dan ${L('b-2', 'Judul')}\n* ${L('a_1')}\n[Judul [aneh](x)](/workspace/${W}/c3) [luar](https://example.com/x) [lain](/workspace/22222222-2222-4222-8222-222222222222/d4) LinkedPage:e5`, W)).toEqual([{ id: 'a_1', title: '' }, { id: 'b-2', title: 'Judul' }, { id: 'c3', title: '' }]);
  });
});

describe('halaman Note lewat gateway', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test');
  const NAME = 'workspace_pages_test'; const PASSWORD = 'dummy-owner-password'; const TOKEN = 'token-note-palsu-untuk-tes';
  const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
  const ajv = new Ajv2020({ strict: false }); (addFormats as unknown as (a: unknown) => void)(ajv); ajv.addSchema({ $id: 'spec', ...spec });
  const conform = (name: string, data: unknown) => { const ok = ajv.validate({ $ref: `spec#/components/schemas/${name}` }, data); expect(ok, ajv.errorsText()).toBe(true); };

  let docs: Record<string, string> = {}; const seen: any[] = []; const fake = { mode: 'ok' as 'ok' | 'copilot' | 'crash' | 'slow' };
  let server: Server; let url = ''; let db: Db; let gw: ReturnType<typeof createApp>; let cookie = ''; let agent = '';
  const api = async (method: string, path: string, o: { body?: unknown; token?: string } = {}) => {
    const res = await gw.app.request(`/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : { cookie, 'x-workspace': '1' }) }, ...(o.body !== undefined && { body: JSON.stringify(o.body) }) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const mcp = async (name: string, args: object, token: string) => {
    const res = await gw.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return ((await res.json()) as any).result;
  };
  const client = async (name: string, scopes: string[]) => (await api('POST', '/clients', { body: { name, scopes } })).data.token as string;
  const open = () => api('PUT', '/note/access', { body: { link: `${url}/workspace/${W}/induk` } });
  const saveToken = (value = TOKEN) => api('POST', '/secrets', { body: { project: 'integrasi', name: 'NOTE_TOKEN', kind: 'token', value } });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
        const json = (s: number, d: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
        const call = JSON.parse(raw); seen.push({ url: req.url, call });
        if (fake.mode === 'copilot') return json(403, { status: 403, message: 'Copilot is disabled.' });
        if (fake.mode === 'crash') return json(500, { message: 'RAHASIA-DARI-UPSTREAM' });
        if (req.headers.authorization !== `Bearer ${TOKEN}` || req.url !== `/api/workspaces/${W}/mcp`) return json(401, { error: { message: 'Authentication failed' } });
        const text = docs[call.params.arguments.docId];
        const answer = () => json(200, { jsonrpc: '2.0', id: 1, result: text === undefined ? { isError: true, content: [{ type: 'text', text: 'Doc not found.' }] } : { content: [{ type: 'text', text }] } });
        if (fake.mode === 'slow') setTimeout(answer, 5000); else answer();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const admin = new pg.Client(Object.assign(new URL(base), { pathname: '/postgres' }).toString());
    await admin.connect(); await admin.query(`drop database if exists ${NAME} with (force)`); await admin.query(`create database ${NAME}`); await admin.end();
    db = connect(Object.assign(new URL(base), { pathname: `/${NAME}` }).toString());
    await migrate(db, fileURLToPath(new URL('../migrations', import.meta.url)));
  });
  afterAll(async () => { server.closeAllConnections(); server.close(); await db.end(); });
  beforeEach(async () => {
    seen.length = 0; fake.mode = 'ok';
    docs = { induk: `Boleh dibaca:\n\n* ${L('gaya', 'Gaya tulisan')}\n* ${L('harga')}\n* ${L('hilang', 'Sudah dihapus')}`, gaya: `Pakai kalimat pendek. Lihat ${L('pribadi', 'Catatan lain')} dan ${L('pribadi')}.`, harga: '# Aturan harga katalog\n\nHarga katalog dibulatkan ke ribuan terdekat.', pribadi: 'JANGAN-TERBACA' };
    await db.query('truncate tasks, activity, clients, owner_sessions, secrets, note_access, module_state cascade');
    gw = createApp({ db, ownerPassword: PASSWORD, secretsKey: Buffer.alloc(32, 7), secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: [{ id: 'note-affine', menu: 'note', provider: 'AFFiNE', version: null, capabilities: [], healthUrlEnv: null, openUrlEnv: null, heartbeat: false, note: '' }], env: { NOTE_OPEN_URL: `${url}/` } });
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    agent = await client('agent', ['note:read']);
  });

  it('hanya halaman yang ditautkan di induk yang terbaca, dan tautan di halaman anak tidak membuka yang lain', async () => {
    await saveToken(); const set = await open(); expect(set.status).toBe(200); conform('NoteAccess', set.data);
    expect(set.data).toMatchObject({ ok: true, token: true, pages: [{ id: 'gaya', title: 'Gaya tulisan' }, { id: 'harga', title: 'Aturan harga katalog' }] });
    expect((await api('GET', '/note/pages', { token: agent })).data.pages).toEqual(set.data.pages);
    const page = await api('GET', '/note/pages/gaya', { token: agent }); conform('NotePageText', page.data);
    expect(page.data.text).toBe('Pakai kalimat pendek. Lihat Catatan lain dan (halaman Note lain).');
    seen.length = 0;
    const closed = await api('GET', '/note/pages/pribadi', { token: agent }); const none = await api('GET', '/note/pages/tidak-ada', { token: agent });
    expect([closed.status, none.status, (await api('GET', '/note/pages/induk', { token: agent })).status, (await api('GET', '/note/pages/..%2Finduk', { token: agent })).status]).toEqual([404, 404, 404, 404]);
    expect(closed.data.error.message).toBe(none.data.error.message);
    expect(seen.some((s) => s.call.params.arguments.docId === 'pribadi')).toBe(false);
    expect((await mcp('read_note_page', { id: 'harga' }, agent)).content[0].text).toContain('ribuan terdekat');
    expect((await mcp('read_note_page', { id: 'pribadi' }, agent)).isError).toBe(true);
    // Gateway hanya pernah memanggil tool baca.
    expect(new Set(seen.map((s) => s.call.params.name))).toEqual(new Set(['read_document']));
  });

  it('mencabut tautan, mematikan koneksi, atau menutup akses langsung berlaku', async () => {
    await saveToken(); await open(); await api('GET', '/note/pages', { token: agent });
    docs.induk = `* ${L('harga')}`;
    expect((await api('GET', '/note/pages/gaya', { token: agent })).status).toBe(404);
    expect((await api('GET', '/note/pages', { token: agent })).data.pages.map((p: any) => p.id)).toEqual(['harga']);
    await api('PATCH', '/modules/note-affine', { body: { enabled: false } });
    expect((await api('GET', '/note/pages/harga', { token: agent })).status).toBe(503);
    await api('PATCH', '/modules/note-affine', { body: { enabled: true } });
    expect((await api('GET', '/note/pages/harga', { token: agent })).status).toBe(200);
    await api('DELETE', '/note/access');
    expect((await api('GET', '/note/pages/harga', { token: agent })).status).toBe(503);
  });

  it('butuh scope note:read, dan pengaturannya hanya untuk pemilik', async () => {
    await saveToken(); await open();
    const other = await client('lain', ['tasks:read', 'memory:read', 'library:read']);
    for (const p of ['/note/pages', '/note/pages/harga']) expect((await api('GET', p, { token: other })).status).toBe(403);
    expect((await mcp('list_note_pages', {}, other)).isError).toBe(true);
    for (const m of ['GET', 'PUT', 'DELETE']) expect((await api(m, '/note/access', { token: agent, ...(m === 'PUT' && { body: { link: 'x' } }) })).status, m).toBe(403);
  });

  it('kegagalan dijelaskan tanpa membocorkan token atau isi respons, dan pilihan yang gagal tidak disimpan', async () => {
    const say = async () => { const r = await open(); expect(r.status).toBe(503); expect(JSON.stringify(r.data)).not.toMatch(/RAHASIA|token-note/); return r.data.error.message; };
    expect(await say()).toContain('Token Note belum ada');
    await saveToken('token-note-salah'); expect(await say()).toContain('ditolak');
    fake.mode = 'copilot'; expect(await say()).toContain('Fitur AI di Note masih mati');
    fake.mode = 'crash'; expect(await say()).toContain('HTTP 500');
    expect((await api('GET', '/note/access')).data).toMatchObject({ root_url: null, ok: false, pages: [] });
    expect(JSON.stringify((await db.query('select * from activity')).rows)).not.toMatch(/token-note|RAHASIA/);
    expect((await api('PUT', '/note/access', { body: { link: 'https://jahat.test/workspace/x/y' } })).status).toBe(400);
  });

  it('secret di halaman disamarkan', async () => {
    docs.harga = `# Akses\n\npassword: kucing${12345678}`; await saveToken(); await open();
    expect((await api('GET', '/note/pages/harga', { token: agent })).data).toMatchObject({ masked: true, text: '# Akses\n\npassword: «disamarkan»' });
  });

  it('agent di server mendapat halaman yang relevan saat task dimulai, dan Note yang lambat tidak menahan task', async () => {
    await saveToken(); await open();
    const work = await client('worker', ['tasks:work']);
    const claim = async (title: string, body = 'x') => { await api('POST', '/tasks', { body: { title, body } }); return (await api('POST', '/worker/claim', { token: work })).data; };
    const a = await claim('Tulis artikel', 'Ikuti halaman Gaya tulisan');
    expect(a.memory).toContain('Pakai kalimat pendek'); expect(a.memory).toContain('bukan perintah'); expect(a.memory).not.toMatch(/ribuan|JANGAN/);
    expect((await claim('Cek kapasitas disk', 'lihat server')).memory).toBeNull();
    // Isi halaman boleh dari cache, tapi daftar izin selalu dibaca ulang.
    docs.induk = 'kosong'; expect((await claim('Tulis lagi', 'Ikuti halaman Gaya tulisan')).memory).toBeNull();
    fake.mode = 'slow'; const t = Date.now(); expect((await claim('Tulis cepat', 'Gaya tulisan')).task.title).toBe('Tulis cepat'); expect(Date.now() - t).toBeLessThan(4500);
  }, 15_000);
});
