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
import { compose } from '../src/notify.js';

const ID = '11111111-1111-4111-8111-111111111111';

describe('isi notifikasi', () => {
  const ev = (action: string, title: string | null, target: string | null = ID) => ({ id: '1', action, target, title });
  it('menyebut kejadian dan judul, dengan tautan ke tempat yang tepat', () => {
    expect(compose([ev('task.blocked', 'Pilih  database\nbaru')])).toEqual([{ text: 'Task menunggu jawaban lo\nPilih database baru', path: `/tasks/${ID}` }]);
    expect(compose([ev('schedule.failed', 'Cek backup'), ev('workflow.failed', 'alur: Rilis'), ev('secret.ask.read', null)]).map((m) => m.path)).toEqual(['/schedules', `/workflows/${ID}`, '/secrets']);
    expect(compose([ev('task.failed', 'x', '../../jahat')])[0]!.path).toBe('/tasks/');
  });
  it('judul yang memuat secret atau data pribadi disembunyikan', () => {
    for (const t of [`Pakai password: kucing${1234567}`, 'Kirim ke budi@contoh.test', 'Telepon 0812-3456-7890']) expect(compose([ev('task.failed', t)])[0]!.text).toBe('Task gagal\n(judul disembunyikan)');
  });
  it('kabar yang banyak digabung jadi satu pesan', () => {
    const [m, ...rest] = compose(Array.from({ length: 14 }, (_, i) => ev('task.failed', `Kerja ${i}`)));
    expect(rest).toEqual([]); expect(m!.path).toBe('/activity'); expect(m!.text).toContain('14 kabar'); expect(m!.text).toContain('Kerja 13'); expect(m!.text).toContain('dan 4 lagi');
  });
});

describe('Telegram lewat gateway', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test');
  const NAME = 'workspace_notify_test'; const PASSWORD = 'dummy-owner-password'; const TOKEN = `1234567:${'palsu_'.repeat(6)}`;
  const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
  const ajv = new Ajv2020({ strict: false }); (addFormats as unknown as (a: unknown) => void)(ajv); ajv.addSchema({ $id: 'spec', ...spec });
  let server: Server; let url = ''; let db: Db; let gw: ReturnType<typeof createApp>; let cookie = ''; let work = '';
  let updates: any[] = []; let sent: any[] = []; let fail: { status: number; body?: object } | undefined; let failAfter = 0;
  const api = async (method: string, path: string, o: { body?: unknown; token?: string } = {}) => {
    const res = await gw.app.request(`/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : { cookie, 'x-workspace': '1' }) }, ...(o.body !== undefined && { body: JSON.stringify(o.body) }) });
    const data = (await res.json()) as any;
    if (res.status === 200 && path.startsWith('/notify') && 'connected' in data) expect(ajv.validate({ $ref: 'spec#/components/schemas/NotifyStatus' }, data), ajv.errorsText()).toBe(true);
    return { status: res.status, data };
  };
  const build = () => createApp({ db, ownerPassword: PASSWORD, secretsKey: Buffer.alloc(32, 7), secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: [], env: { TELEGRAM_API: url, PUBLIC_URL: 'https://ws.contoh.test/' } });
  const saveToken = (value = TOKEN) => api('POST', '/secrets', { body: { project: 'integrasi', name: 'TELEGRAM_BOT_TOKEN', kind: 'token', value } });
  const say = (text: string, chat: object = {}) => updates.push({ update_id: updates.length + 1, message: { text, chat: { id: 42, type: 'private', first_name: 'Mike', username: 'mike_tes', ...chat } } });
  const pair = async () => { await saveToken(); const p = await api('POST', '/notify/pair'); const code = new URL(p.data.url).searchParams.get('start')!; say(`/start ${code}`); const r = await api('POST', '/notify/pair/check'); sent = []; return r; };
  const task = async (title: string, report: object) => { const { data } = await api('POST', '/tasks', { body: { title } }); await api('POST', '/worker/claim', { token: work }); expect((await api('POST', `/tasks/${data.id}/report`, { token: work, body: report })).status).toBe(200); return data.id as string; };
  /** Kejadian dianggap matang setelah dua detik; di tes waktunya dimundurkan. */
  const tick = async () => { await db.query(`update activity set at = at - interval '10 seconds'`); await gw.notify.tick(); };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
        const json = (s: number, d: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
        const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '');
        if (m?.[1] !== TOKEN) return json(401, { ok: false, description: 'Unauthorized RAHASIA-UPSTREAM' });
        if (m[2] === 'getMe') return json(200, { ok: true, result: { username: 'workspace_tes_bot' } });
        if (m[2] === 'getUpdates') return json(200, { ok: true, result: updates });
        if (fail && sent.length >= failAfter) return json(fail.status, { ok: false, description: 'RAHASIA-UPSTREAM', ...fail.body });
        sent.push(JSON.parse(raw)); json(200, { ok: true, result: {} });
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
    updates = []; sent = []; fail = undefined; failAfter = 0;
    await db.query('truncate tasks, activity, clients, owner_sessions, secrets, notify_target cascade');
    gw = build();
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    work = (await api('POST', '/clients', { body: { name: 'worker', scopes: ['tasks:work', 'tasks:read'] } })).data.token;
  });

  it('hanya chat pribadi yang mengirim kode dari tautan yang bisa tersambung', async () => {
    expect((await api('POST', '/notify/pair')).data.error.message).toContain('Token bot belum ada');
    await saveToken();
    expect((await api('POST', '/notify/pair/check')).status).toBe(409);
    const p = (await api('POST', '/notify/pair')).data; expect(p.url).toMatch(/^https:\/\/t\.me\/workspace_tes_bot\?start=[0-9a-f]{32}$/);
    const code = p.url.split('=')[1];
    say('/start'); say('/start 00000000000000000000000000000000', { id: 7 }); say(`/start ${code}`, { id: -9, type: 'group' });
    expect((await api('POST', '/notify/pair/check')).data.connected).toBe(false); expect(sent).toEqual([]);
    say(`/start ${code}`);
    expect((await api('POST', '/notify/pair/check')).data).toMatchObject({ connected: true, label: 'Mike @mike_tes', kinds: ['waiting', 'secret', 'failed'], error: null });
    expect(sent).toHaveLength(1); expect(sent[0].chat_id).toBe(42);
    // Kodenya sekali pakai.
    say(`/start ${code}`, { id: 99 }); expect((await api('POST', '/notify/pair/check')).status).toBe(409);
  });

  it('task yang butuh jawaban sampai sekali, dengan tombol ke task-nya dan tanpa isi pertanyaan', async () => {
    await task('Sebelum tersambung', { status: 'failed', error: 'x' }); await pair();
    const id = await task('Pilih database', { status: 'blocked', question: 'ISI-PERTANYAAN' });
    await gw.notify.tick(); expect(sent).toEqual([]); // belum matang
    await tick(); await tick(); await Promise.all([gw.notify.tick(), gw.notify.tick()]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ chat_id: 42, text: 'Task menunggu jawaban lo\nPilih database', reply_markup: { inline_keyboard: [[{ url: `https://ws.contoh.test/tasks/${id}` }]] } });
    expect(JSON.stringify(sent)).not.toContain('ISI-PERTANYAAN');
  });

  it('jadwal dan alur gagal serta permintaan secret ikut dikirim, tanpa alasannya', async () => {
    await pair();
    const ask = (await api('POST', '/clients', { body: { name: 'codex', scopes: ['secrets:request'] } })).data.token;
    await api('POST', '/secrets', { body: { project: 'demo', name: 'KUNCI', kind: 'token', value: 'nilai-palsu' } });
    expect((await api('POST', '/secret-requests', { token: ask, body: { action: 'read', project: 'demo', reason: 'ALASAN-AGENT' } })).status).toBeLessThan(300);
    await db.query(`insert into activity (actor, action, target, detail, outcome) values ('Cek backup', 'schedule.failed', $1, 'DETAIL-SERVER', 'error')`, [ID]);
    await tick();
    expect(sent.map((s) => s.text)).toEqual(['Agent minta izin memakai secret', 'Jadwal gagal\nCek backup']);
    expect(JSON.stringify(sent)).not.toMatch(/ALASAN|DETAIL|KUNCI/);
  });

  it('jenis yang dimatikan tidak dikirim, dan tidak menyusul saat dinyalakan', async () => {
    await pair(); await task('Selesai diam', { status: 'completed', result: 'ok' }); await tick(); expect(sent).toEqual([]);
    expect((await api('PATCH', '/notify', { body: { kinds: ['done'] } })).data.kinds).toEqual(['done']);
    await tick(); expect(sent).toEqual([]);
    await task('Selesai kabar', { status: 'completed', result: 'ISI-HASIL' }); await task('Gagal diam', { status: 'failed', error: 'x' }); await tick();
    expect(sent.map((s) => s.text)).toEqual(['Task selesai\nSelesai kabar']);
    expect((await api('PATCH', '/notify', { body: { kinds: ['lain'] } })).status).toBe(400);
  });

  it('kabar tidak hilang atau dobel saat Telegram gagal di tengah, dan gateway dihidupkan ulang', async () => {
    await pair(); await task('Satu', { status: 'failed', error: 'x' }); await task('Dua', { status: 'failed', error: 'x' });
    fail = { status: 500 }; failAfter = 1; await tick(); await gw.notify.tick();
    expect(sent.map((s) => s.text)).toEqual(['Task gagal\nSatu']);
    const st = (await api('GET', '/notify')).data; expect(st.error).toContain('HTTP 500'); expect(JSON.stringify(st)).not.toMatch(/RAHASIA|palsu/);
    fail = undefined; gw = build(); await tick();
    expect(sent.map((s) => s.text)).toEqual(['Task gagal\nSatu', 'Task gagal\nDua']);
    expect((await api('GET', '/notify')).data.error).toBeNull();
  });

  it('token salah dijelaskan tanpa membocorkannya, dan jeda dari Telegram dipatuhi', async () => {
    await saveToken(TOKEN.replace('1234567', '7654321')); const bad = await api('POST', '/notify/pair');
    expect(bad.status).toBe(503); expect(JSON.stringify(bad.data)).not.toMatch(/palsu|RAHASIA|7654321/);
    await db.query('truncate secrets cascade'); await pair(); await task('Tunggu', { status: 'failed', error: 'x' });
    fail = { status: 429, body: { parameters: { retry_after: 60 } } }; await tick(); fail = undefined; await tick(); expect(sent).toEqual([]);
    expect((await api('POST', '/notify/test')).status).toBe(200); await tick(); expect(sent.map((s) => s.text.split('\n')[0])).toEqual(['Tes dari Workspace. Notifikasi berfungsi.', 'Task gagal']);
    expect(JSON.stringify((await db.query('select * from activity')).rows)).not.toMatch(/palsu/);
  });

  it('hanya pemilik yang mengatur, dan setelah diputus tidak ada yang terkirim', async () => {
    await pair();
    for (const [m, p] of [['GET', ''], ['PATCH', ''], ['DELETE', ''], ['POST', '/pair'], ['POST', '/pair/check'], ['POST', '/test']] as const) expect((await api(m, `/notify${p}`, { token: work, ...(m === 'PATCH' && { body: { kinds: [] } }) })).status, p).toBe(403);
    await api('DELETE', '/notify'); await task('Diam', { status: 'failed', error: 'x' }); await tick(); expect(sent).toEqual([]);
    expect((await api('POST', '/notify/test')).status).toBe(409);
  });
});
