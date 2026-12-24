import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { connect, migrate, type Db } from '../src/db.js';
import { MAX_STEPS, childrenOf, descendantsOf, order, validateSteps, type Step } from '../src/workflow-graph.js';

// Database sendiri, supaya tidak bentrok dengan test lain yang jalan paralel.
const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test');
const DB_NAME = 'workspace_workflow_test';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const PASSWORD = 'dummy-owner-password';
const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
const ajv = new Ajv2020({ strict: false });
(addFormats as unknown as (a: unknown) => void)(ajv);
ajv.addSchema({ $id: 'spec', ...spec });

const step = (id: string, parent: string | null, extra: Partial<Step> = {}): Step => ({ id, title: `Langkah ${id}`, body: `Kerjakan ${id}`, agent: null, parent, ...extra });
const CHAIN: Step[] = [
  step('a', null, { title: 'Ambil data', body: 'Ambil data penjualan' }),
  step('b', 'a', { title: 'Olah data', body: 'Olah data tadi', agent: 'claude' }),
  step('c', 'b', { title: 'Kirim laporan', body: 'Tulis laporan' }),
];

describe('graf alur', () => {
  it('menerima pohon yang sah dan mengurutkannya dari akar', () => {
    expect(validateSteps(CHAIN)).toEqual([]);
    expect(order(CHAIN).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    const fan = [step('a', null), step('b', 'a'), step('c', 'a'), step('d', 'b')];
    expect(validateSteps(fan)).toEqual([]);
    expect(order(fan).map((s) => s.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(childrenOf(fan, 'a').map((s) => s.id)).toEqual(['b', 'c']);
    expect(descendantsOf(fan, 'a')).toEqual(['b', 'c', 'd']);
    expect(descendantsOf(fan, 'b')).toEqual(['d']);
  });

  it('menolak yang tidak bisa dijalankan, dengan alasan yang jelas', () => {
    expect(validateSteps([]).join()).toContain('minimal satu langkah');
    expect(validateSteps([step('a', null), step('b', null)]).join()).toContain('satu langkah awal');
    expect(validateSteps([step('a', 'b'), step('b', 'a')]).join()).toContain('belum punya langkah awal');
    expect(validateSteps([step('a', null), step('b', 'tidak-ada')]).join()).toContain('induk yang tidak ada');
    expect(validateSteps([step('a', null), step('a', null)]).join()).toContain('ID langkah dobel');
    expect(validateSteps([step('a', null), step('b', 'c'), step('c', 'b')]).join()).toContain('tidak tersambung');
    expect(validateSteps([step('a', null), step('b', 'b')]).join()).toContain('tidak tersambung');
    const many = [step('s0', null), ...Array.from({ length: MAX_STEPS }, (_, i) => step(`s${i + 1}`, 's0'))];
    expect(validateSteps(many).join()).toContain(`maksimal ${MAX_STEPS}`);
  });
});

describe('alur kerja', () => {
  let db: Db; let gw: ReturnType<typeof createApp>; let cookie = ''; let worker = '';

  function deref(node: any): any { return node?.$ref ? node.$ref.slice(2).split('/').reduce((o: any, k: string) => o[k.replaceAll('~1', '/')], spec) : node; }
  /** Semua jawaban dicocokkan dengan kontrak yang diterbitkan. */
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
  async function api(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    else if (!opts.anon) { headers.cookie = cookie; headers['x-workspace'] = '1'; }
    const res = await gw.app.request(`/api/v1${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const data: any = await res.json();
    conform(method, `/api/v1${path}`, res.status, data);
    return { status: res.status, data };
  }
  const client = async (name: string, scopes: string[]) => (await api('POST', '/clients', { body: { name, scopes } })).data.token as string;
  const make = (name = 'Laporan harian', steps: Step[] = CHAIN) => api('POST', '/workflows', { body: { name, description: '', project: null, steps } });
  const statuses = (run: any) => run.steps.map((s: any) => s.status);
  const getRun = async (id: string) => (await api('GET', `/workflow-runs/${id}`)).data;
  /** Worker mengambil task berikutnya, memastikan judulnya, lalu melapor. Hasilnya task yang diambil. */
  async function work(title: string, report: object) {
    const task = (await api('POST', '/worker/claim', { token: worker })).data.task;
    expect(task?.title).toBe(title);
    await api('POST', `/tasks/${task.id}/report`, { token: worker, body: report });
    return task;
  }
  const done = (result: string) => ({ status: 'completed', result });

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
    await db.query('truncate workflows, tasks, activity, clients, owner_sessions cascade');
    gw = createApp({ db, ownerPassword: PASSWORD, secretsKey: Buffer.alloc(32, 7), secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: [] });
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    worker = await client('worker', ['tasks:work']);
  });

  it('satu alur tiga langkah jalan sampai selesai, hasil tiap langkah dibawa ke langkah berikutnya', async () => {
    const w = await make();
    expect(w.status).toBe(201);
    expect(w.data).toMatchObject({ name: 'Laporan harian', version: 1, last_run: null });
    const started = await api('POST', `/workflows/${w.data.id}/runs`);
    expect(started.status).toBe(201);
    expect(statuses(started.data)).toEqual(['running', 'pending', 'pending']);
    const id = started.data.id;

    await work('Laporan harian: Ambil data', done('penjualan 120 unit'));
    await gw.workflows.tick();
    expect(statuses(await getRun(id))).toEqual(['completed', 'running', 'pending']);

    const b = await work('Laporan harian: Olah data', done('rata-rata 40 per hari'));
    expect(b.body).toContain('Olah data tadi');
    expect(b.body).toContain('Hasil langkah sebelumnya (Ambil data)');
    expect(b.body).toContain('penjualan 120 unit');
    expect(b.agent).toBe('claude');
    expect(b.project).toBeNull();
    await gw.workflows.tick();

    const c = await work('Laporan harian: Kirim laporan', done('laporan terkirim'));
    expect(c.body).toContain('rata-rata 40 per hari');
    await gw.workflows.tick();

    const final = await getRun(id);
    expect(final).toMatchObject({ status: 'completed', name: 'Laporan harian', version: 1 });
    expect(statuses(final)).toEqual(['completed', 'completed', 'completed']);
    expect(final.finished_at).not.toBeNull();
    expect((await api('GET', '/workflows')).data.workflows[0].last_run).toMatchObject({ id, status: 'completed' });
    expect((await api('GET', `/workflows/${w.data.id}/runs`)).data.runs).toHaveLength(1);
  });

  it('satu langkah gagal: yang di bawahnya dilewati, run gagal, dan setelah diulang alur selesai', async () => {
    const w = await make();
    const id = (await api('POST', `/workflows/${w.data.id}/runs`)).data.id;
    await work('Laporan harian: Ambil data', done('data ada'));
    await gw.workflows.tick();
    const b = await work('Laporan harian: Olah data', { status: 'failed', error: 'agent kehabisan waktu' });
    await gw.workflows.tick();

    const failed = await getRun(id);
    expect(failed.status).toBe('failed');
    expect(statuses(failed)).toEqual(['completed', 'failed', 'skipped']);
    expect(failed.steps[1]).toMatchObject({ detail: 'agent kehabisan waktu', task_id: b.id, task_status: 'failed' });
    expect(failed.steps[2].task_id).toBeNull();
    expect(failed.finished_at).not.toBeNull();
    expect((await db.query(`select outcome from activity where action = 'workflow.failed'`)).rows).toEqual([{ outcome: 'error' }]);
    // run yang sudah gagal tidak berubah lagi hanya karena di-tick
    await gw.workflows.tick();
    expect(statuses(await getRun(id))).toEqual(['completed', 'failed', 'skipped']);

    expect((await api('POST', `/workflow-runs/${id}/steps/a/retry`)).status).toBe(409);
    const retried = await api('POST', `/workflow-runs/${id}/steps/b/retry`);
    expect(retried.status).toBe(200);
    expect(retried.data.status).toBe('running');
    expect(statuses(retried.data)).toEqual(['completed', 'running', 'pending']);
    expect(retried.data.steps[1]).toMatchObject({ task_id: b.id, task_status: 'queued', detail: '' });
    expect(retried.data.finished_at).toBeNull();

    expect((await work('Laporan harian: Olah data', done('kali ini berhasil'))).id).toBe(b.id);
    await gw.workflows.tick();
    const c = await work('Laporan harian: Kirim laporan', done('terkirim'));
    expect(c.body).toContain('kali ini berhasil');
    await gw.workflows.tick();
    const final = await getRun(id);
    expect(final.status).toBe('completed');
    expect(statuses(final)).toEqual(['completed', 'completed', 'completed']);
  });

  it('cabang lain tetap jalan saat satu cabang gagal, dan run baru ditutup setelah semuanya selesai', async () => {
    const w = await make('Cabang', [step('a', null), step('b', 'a'), step('c', 'a'), step('d', 'b')]);
    const id = (await api('POST', `/workflows/${w.data.id}/runs`)).data.id;
    await work('Cabang: Langkah a', done('ok'));
    await gw.workflows.tick();
    expect(statuses(await getRun(id))).toEqual(['completed', 'running', 'running', 'pending']);

    await work('Cabang: Langkah b', { status: 'failed', error: 'rusak' });
    await gw.workflows.tick();
    const mid = await getRun(id);
    expect(statuses(mid)).toEqual(['completed', 'failed', 'running', 'skipped']);
    expect(mid.status).toBe('running');
    expect(mid.finished_at).toBeNull();

    await work('Cabang: Langkah c', done('c selesai'));
    await gw.workflows.tick();
    const end = await getRun(id);
    expect(statuses(end)).toEqual(['completed', 'failed', 'completed', 'skipped']);
    expect(end.status).toBe('failed');
  });

  it('tick dan advance bersamaan tidak membuat task ganda', async () => {
    const w = await make();
    const id = (await api('POST', `/workflows/${w.data.id}/runs`)).data.id;
    await work('Laporan harian: Ambil data', done('ok'));
    await Promise.all([gw.workflows.tick(), gw.workflows.tick(), gw.workflows.advance(id), gw.workflows.advance(id)]);
    expect((await db.query(`select count(*)::int n from tasks where title = 'Laporan harian: Olah data'`)).rows[0].n).toBe(1);
    expect((await db.query(`select count(*)::int n from tasks`)).rows[0].n).toBe(2);
  });

  it('langkah yang menunggu jawaban pemilik terlihat, dan membatalkan run membatalkan task-nya', async () => {
    const w = await make();
    const id = (await api('POST', `/workflows/${w.data.id}/runs`)).data.id;
    const a = await work('Laporan harian: Ambil data', { status: 'blocked', question: 'Pakai data bulan apa?' });
    await gw.workflows.tick();
    const waiting = await getRun(id);
    expect(waiting.status).toBe('running');
    expect(waiting.steps[0]).toMatchObject({ status: 'running', task_status: 'blocked' });

    const cancelled = await api('POST', `/workflow-runs/${id}/cancel`, { body: {} });
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.status).toBe('cancelled');
    expect(statuses(cancelled.data)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect((await api('GET', `/tasks/${a.id}`)).data.status).toBe('cancelled');
    expect((await db.query(`select count(*)::int n from tasks`)).rows[0].n).toBe(1);
    expect((await api('POST', `/workflow-runs/${id}/cancel`, { body: {} })).status).toBe(409);
    expect((await api('POST', `/workflow-runs/${id}/steps/a/retry`)).status).toBe(409);
    await gw.workflows.tick();
    expect((await getRun(id)).status).toBe('cancelled');
  });

  it('task yang dibatalkan dari halaman Task membuat langkahnya dibatalkan dan run gagal, lalu bisa diulang', async () => {
    const w = await make();
    const id = (await api('POST', `/workflows/${w.data.id}/runs`)).data.id;
    const a = (await getRun(id)).steps[0];
    await api('POST', `/tasks/${a.task_id}/cancel`);
    await gw.workflows.tick();
    const run = await getRun(id);
    expect(statuses(run)).toEqual(['cancelled', 'skipped', 'skipped']);
    expect(run.status).toBe('failed');
    expect(run.steps[0].detail).toBe('Task dibatalkan.');
    const retried = await api('POST', `/workflow-runs/${id}/steps/a/retry`);
    expect(statuses(retried.data)).toEqual(['running', 'pending', 'pending']);
    expect(retried.data.status).toBe('running');
  });

  it('versi: hanya bertambah kalau isinya berubah, dan memulihkan dicatat sebagai versi baru', async () => {
    const w = (await make()).data;
    const same = await api('PUT', `/workflows/${w.id}`, { body: { name: 'Laporan harian', description: '', project: null, steps: CHAIN, note: 'tanpa perubahan' } });
    expect(same.data.version).toBe(1);
    expect((await api('GET', `/workflows/${w.id}/versions`)).data.versions).toHaveLength(1);

    const edited = CHAIN.map((s) => (s.id === 'b' ? { ...s, title: 'Olah dan rangkum' } : s));
    const v2 = await api('PUT', `/workflows/${w.id}`, { body: { name: 'Laporan harian', description: 'tiap pagi', project: null, steps: edited, note: 'ganti judul' } });
    expect(v2.data).toMatchObject({ version: 2, description: 'tiap pagi' });
    expect(v2.data.steps[1].title).toBe('Olah dan rangkum');

    const run = (await api('POST', `/workflows/${w.id}/runs`)).data;
    const v3 = await api('POST', `/workflows/${w.id}/versions/1/restore`);
    expect(v3.status).toBe(200);
    expect(v3.data).toMatchObject({ version: 3, description: '' });
    expect(v3.data.steps).toEqual(CHAIN);
    expect(v3.data.steps.map((s: Step) => s.id)).toEqual(['a', 'b', 'c']);

    const versions = (await api('GET', `/workflows/${w.id}/versions`)).data.versions;
    expect(versions.map((v: any) => v.version)).toEqual([3, 2, 1]);
    expect(versions.map((v: any) => v.note)).toEqual(['pulihkan dari v1', 'ganti judul', 'versi pertama']);
    expect(versions[0]).toMatchObject({ by: 'mike', step_count: 3 });
    expect((await api('POST', `/workflows/${w.id}/versions/1/restore`)).data.version).toBe(3);
    expect((await api('POST', `/workflows/${w.id}/versions/99/restore`)).status).toBe(404);

    // run yang sedang jalan memakai salinan definisinya sendiri
    expect(run.version).toBe(2);
    expect((await getRun(run.id)).steps[1].title).toBe('Olah dan rangkum');
  });

  it('menolak alur yang tidak bisa dijalankan, nama kembar, dan akses tanpa hak', async () => {
    const bad = async (steps: Step[]) => { const r = await make('Rusak', steps); expect(r.status).toBe(400); return r.data.error.message as string; };
    expect(await bad([step('a', null), step('b', null)])).toContain('satu langkah awal');
    expect(await bad([step('a', null), step('b', 'tidak-ada')])).toContain('induk yang tidak ada');
    expect(await bad([step('a', null), step('b', 'c'), step('c', 'b')])).toContain('tidak tersambung');
    expect(await bad([])).toContain('minimal satu langkah');
    expect((await make('Rusak', [{ ...step('A B', null) }])).status).toBe(400);
    expect((await api('GET', '/workflows')).data.workflows).toEqual([]);

    expect((await make('Sama')).status).toBe(201);
    expect((await make('Sama')).status).toBe(409);

    const reader = await client('pembaca', ['tasks:read']);
    expect((await api('GET', '/workflows', { token: reader })).status).toBe(200);
    expect((await api('POST', '/workflows', { token: reader, body: { name: 'Baru', steps: CHAIN } })).status).toBe(403);
    expect((await api('POST', `/workflows/${(await api('GET', '/workflows')).data.workflows[0].id}/runs`, { token: reader })).status).toBe(403);
    expect((await api('GET', '/workflows', { anon: true })).status).toBe(401);
    expect((await api('GET', '/workflows/bukan-uuid')).status).toBe(404);
  });

  it('wizard: satu permintaan jadi rencana, bisa direvisi, lalu jalan sekali sebagai task per agent', async () => {
    const plan = (steps: object[]) => done(`Rencana\n\`\`\`json\n${JSON.stringify({ steps })}\n\`\`\``);
    const made = await api('POST', '/wizard', { body: { text: 'Bikin halaman kontak', project: 'demo' } });
    expect(made.status).toBe(201);
    expect(made.data).toMatchObject({ status: 'queued', steps: [], started: false });
    const id = made.data.id;
    expect((await api('POST', `/wizard/${id}/start`)).status).toBe(409);
    await work('Rencana: Bikin halaman kontak', done('Maaf, tidak ada rencana.'));
    expect((await api('GET', `/wizard/${id}`)).data.problem).toContain('tidak memberi rencana');
    expect((await api('POST', `/wizard/${id}/start`)).status).toBe(409);

    await api('POST', `/wizard/${id}/revise`, { body: { text: 'tulis ulang' } });
    await work('Rencana: Bikin halaman kontak', plan([{ id: 'x', title: 'Backend', body: 'Buat API', agent: 'codex', parent: null }, { id: 'y', title: 'Tampilan', body: 'Buat form', agent: 'claude', parent: 'x' }]));
    expect((await api('GET', `/wizard/${id}`)).data).toMatchObject({ problem: null, steps: [{ id: 's1', agent: 'codex' }, { id: 's2', agent: 'claude', parent: 's1' }] });
    const clicks = await Promise.all([api('POST', `/wizard/${id}/start`), api('POST', `/wizard/${id}/start`)]);
    expect(clicks.map((r) => r.status).sort()).toEqual([200, 409]);
    const started = (await api('GET', `/wizard/${id}`)).data;
    expect(started.started).toBe(true);
    expect((await getRun(started.run_id)).steps.map((x: any) => x.title)).toEqual(['Backend', 'Tampilan']);
    const first = (await api('POST', '/worker/claim', { token: worker })).data.task;
    expect(first).toMatchObject({ agent: 'codex', project: 'demo' });
    expect((await api('POST', `/wizard/${id}/revise`, { body: { text: 'terlambat' } })).status).toBe(409);
    expect((await api('GET', '/workflows')).data.workflows).toHaveLength(1);
    expect((await api('GET', '/wizard', { token: await client('semua', ['tasks:read', 'tasks:write']) })).status).toBe(403);
  });

  it('alur dengan run yang berjalan tidak bisa dihapus, setelah dibatalkan bisa', async () => {
    const w = (await make()).data;
    const run = (await api('POST', `/workflows/${w.id}/runs`)).data;
    expect((await api('DELETE', `/workflows/${w.id}`)).status).toBe(409);
    await api('POST', `/workflow-runs/${run.id}/cancel`, { body: {} });
    expect((await api('DELETE', `/workflows/${w.id}`)).status).toBe(200);
    expect((await api('GET', '/workflows')).data.workflows).toEqual([]);
    expect((await api('GET', `/workflow-runs/${run.id}`)).status).toBe(404);
  });
});
