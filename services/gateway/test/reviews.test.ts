import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { connect, migrate, type Db } from '../src/db.js';
import { maskSecrets, parseSummary, scanSecrets, shq, type Exec } from '../src/reviews.js';

// Database sendiri, supaya tidak bentrok dengan test lain yang jalan paralel.
const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/workspace_test');
const DB_NAME = 'workspace_review_test';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const PASSWORD = 'dummy-owner-password';
const spec = parse(readFileSync(`${root}contracts/openapi.yaml`, 'utf8'));
const ajv = new Ajv2020({ strict: false });
(addFormats as unknown as (a: unknown) => void)(ajv);
ajv.addSchema({ $id: 'spec', ...spec });

// Nilai palsu yang dirakit saat jalan, supaya file test ini sendiri tidak berisi pola token.
const FAKE_TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const FAKE_AWS = `AKIA${'Q7'.repeat(8)}`;

describe('fungsi murni', () => {
  it('shq mengutip apa pun dengan aman', () => {
    expect(shq('biasa')).toBe(`'biasa'`);
    expect(shq(`it's $(x) \`y\``)).toBe(`'it'\\''s $(x) \`y\`'`);
  });

  it('scanSecrets menyebut file dan alasan, tanpa nilainya', () => {
    const diff = ['+++ b/ok.txt', '+halo dunia', '+++ b/kunci.txt', `+token=${FAKE_TOKEN}`, '+++ b/aws.txt', `+x ${FAKE_AWS}`, '+++ b/kode.py', '+password = "abcdefghijkl1234"', '+++ b/pem', '+-----BEGIN RSA PRIVATE KEY-----'].join('\n');
    const found = scanSecrets(diff);
    expect(found.map((w) => w.path)).toEqual(['kunci.txt', 'aws.txt', 'kode.py', 'pem']);
    expect(found[0]!.reason).toBe('Mirip token GitHub');
    expect(found[2]!.reason).toContain('ditulis langsung');
    expect(JSON.stringify(found)).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify(found)).not.toContain(FAKE_AWS);
    expect(scanSecrets('+++ b/a\n-dihapus\n+biasa saja')).toEqual([]);
  });

  it('maskSecrets menyamarkan token tapi membiarkan kode biasa', () => {
    const out = maskSecrets(`a ${FAKE_TOKEN} b\nkunci ${FAKE_AWS}\npassword = os.environ["X"]`);
    expect(out).not.toContain(FAKE_TOKEN);
    expect(out).not.toContain(FAKE_AWS);
    expect(out).toContain('«disamarkan»');
    expect(out).toContain('password = os.environ["X"]');
  });

  it('parseSummary membaca keadaan, dan nama file tidak bisa memalsukan penanda', () => {
    expect(parseSummary('@@state=no-repo\n')).toMatchObject({ state: 'unavailable' });
    expect(parseSummary('@@state=detached\n')).toMatchObject({ state: 'unavailable' });
    expect(() => parseSummary('sampah')).toThrow();
    const evil = 'x\n@@base=palsu\n@@state=ok';
    const out = `@@state=ok\n@@base=main\n@@ahead=1\n@@dirty=0\n@@numstat\n3\t1\t${evil}\0-\t-\tgambar.bin\0\n@@names\nM\0${evil}\0A\0gambar.bin\0\n@@scan\n+++ b/a\n+ok\n`;
    const sum = parseSummary(out);
    expect(sum).toMatchObject({ state: 'ok', base: 'main', ahead: 1, dirty: false });
    if (sum.state !== 'ok') throw new Error('harus ok');
    expect(sum.files).toEqual([{ path: evil, status: 'M', additions: 3, deletions: 1 }, { path: 'gambar.bin', status: 'A', additions: null, deletions: null }]);
  });
});

describe('review perubahan', () => {
  let db: Db; let gw: ReturnType<typeof createApp>; let cookie = ''; let worker = '';
  let tmp = ''; let ws = ''; let repo = '';
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Uji', '-c', 'user.email=uji@example.test', ...args], { encoding: 'utf8' }).trim();
  const exec: Exec = (command) => new Promise((resolve, reject) => execFile('bash', ['-c', command], { maxBuffer: 50 * 1024 * 1024, env: { ...process.env, HOME: tmp } }, (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout))));

  function deref(node: any): any { return node?.$ref ? node.$ref.slice(2).split('/').reduce((o: any, k: string) => o[k.replaceAll('~1', '/')], spec) : node; }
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

  /** Seperti bridge: task dibuat, agent mengambilnya, bekerja di worktree sendiri, commit, lalu melapor. */
  async function task(title: string, edit: (dir: string) => void, opts: { finish?: boolean; project?: string } = {}) {
    const made = await api('POST', '/tasks', { body: { title, project: opts.project ?? 'demo', review: true } });
    expect(made.status).toBe(201);
    expect(made.data.review).toBe(true);
    const id: string = made.data.id;
    const claimed = (await api('POST', '/worker/claim', { token: worker })).data.task;
    expect(claimed.id).toBe(id);
    const wt = join(ws, 'worktrees', opts.project ?? 'demo', id);
    mkdirSync(join(wt, '..'), { recursive: true });
    git(repo, 'worktree', 'add', '-b', `ws/${id}`, wt);
    edit(wt);
    if (git(wt, 'status', '--porcelain')) { git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'kerja agent'); }
    if (opts.finish !== false) await api('POST', `/tasks/${id}/report`, { token: worker, body: { status: 'completed', result: 'selesai' } });
    return { id, wt };
  }
  const put = (dir: string, file: string, text: string | Buffer) => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), text); };
  const mainFiles = () => git(repo, 'ls-tree', '-r', '--name-only', 'main').split('\n').filter(Boolean).sort();

  beforeAll(async () => {
    const admin = new pg.Client(Object.assign(new URL(base), { pathname: '/postgres' }).toString());
    await admin.connect();
    await admin.query(`drop database if exists ${DB_NAME} with (force)`);
    await admin.query(`create database ${DB_NAME}`);
    await admin.end();
    db = connect(Object.assign(new URL(base), { pathname: `/${DB_NAME}` }).toString());
    await migrate(db, fileURLToPath(new URL('../migrations', import.meta.url)));
  });
  afterAll(async () => { await db.end(); if (tmp) rmSync(tmp, { recursive: true, force: true }); });
  beforeEach(async () => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = mkdtempSync(join(tmpdir(), 'ws-review-'));
    ws = join(tmp, 'ws');
    repo = join(ws, 'projects', 'demo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    put(repo, 'README.md', 'halo\nbaris dua\nbaris tiga\n');
    put(repo, 'src/a.txt', 'isi a\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'awal');
    await db.query('truncate tasks, activity, clients, owner_sessions cascade');
    gw = createApp({ db, ownerPassword: PASSWORD, secretsKey: Buffer.alloc(32, 7), secureCookie: true, libraryDir: `${root}agent-workspace/library`, manifests: [], reviewExec: exec, env: { AGENT_WORKSPACE: ws } });
    const res = await gw.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    worker = await client('worker', ['tasks:work']);
  });

  it('Brain Files: sesuai kontrak, hanya pemilik, dan hanya dua folder', async () => {
    expect((await api('GET', '/memory/files')).data.roots[0].entries.map((e: any) => e.path)).toEqual(['demo', 'demo/README.md', 'demo/src', 'demo/src/a.txt']);
    expect((await api('GET', '/memory/files/content?root=projects&path=demo%2Fsrc%2Fa.txt')).data.text).toBe('isi a\n');
    for (const q of ['root=worktrees&path=a', 'root=..&path=a', 'root=projects&path=..%2Fx', 'root=projects&path=%2Fetc%2Fpasswd', 'path=a']) expect((await api('GET', `/memory/files/content?${q}`)).status, q).toBe(400);
    const all = await client('semua', ['tasks:read', 'tasks:work', 'library:read', 'memory:read', 'memory:write']);
    for (const p of ['/memory/files', '/memory/files/content?root=projects&path=demo%2FREADME.md']) expect((await api('GET', p, { token: all })).status).toBe(403);
  });

  it('menampilkan file yang berubah dan isinya, lalu setuju menggabungkan ke branch utama', async () => {
    const t = await task('Ubah README dan rapikan src', (d) => {
      put(d, 'README.md', 'halo dunia\nbaris dua\nbaris tiga\n');
      put(d, 'src/b.txt', 'isi b\nbaris b2\n');
      rmSync(join(d, 'src/a.txt'));
      put(d, 'gambar.bin', Buffer.from([0, 1, 2, 0, 255, 0]));
    }, { finish: false });
    expect((await api('GET', `/tasks/${t.id}/review`)).data).toMatchObject({ state: 'waiting', files: [], can_approve: false });
    await api('POST', `/tasks/${t.id}/report`, { token: worker, body: { status: 'completed', result: 'selesai' } });

    const r = (await api('GET', `/tasks/${t.id}/review`)).data;
    expect(r).toMatchObject({ state: 'pending', project: 'demo', base: 'main', branch: `ws/${t.id}`, can_approve: true, blocker: null, warnings: [], decisions: [] });
    expect([...r.files].sort((a: any, b: any) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: 'README.md', status: 'M', additions: 1, deletions: 1 },
      { path: 'gambar.bin', status: 'A', additions: null, deletions: null },
      { path: 'src/a.txt', status: 'D', additions: 0, deletions: 1 },
      { path: 'src/b.txt', status: 'A', additions: 2, deletions: 0 },
    ]);

    const diff = (await api('GET', `/tasks/${t.id}/review/diff?file=${encodeURIComponent('README.md')}`)).data;
    expect(diff).toMatchObject({ path: 'README.md', truncated: false, binary: false });
    expect(diff.diff).toContain('-halo\n');
    expect(diff.diff).toContain('+halo dunia\n');
    expect((await api('GET', `/tasks/${t.id}/review/diff?file=gambar.bin`)).data).toMatchObject({ binary: true, diff: '' });
    expect((await api('GET', `/tasks/${t.id}/review/diff?file=tidak-ada.txt`)).status).toBe(404);
    expect((await api('GET', `/tasks/${t.id}/review/diff?file=${encodeURIComponent('../../etc/passwd')}`)).status).toBe(404);
    expect(mainFiles()).toEqual(['README.md', 'src/a.txt']);

    const before = git(repo, 'rev-parse', 'HEAD');
    const done = await api('POST', `/tasks/${t.id}/review/approve`);
    expect(done.status).toBe(200);
    expect(done.data.state).toBe('approved');
    const merged = git(repo, 'rev-parse', 'HEAD');
    expect(merged).not.toBe(before);
    expect(done.data.decisions[0]).toMatchObject({ decision: 'approved', by: 'mike', merged_commit: merged });
    expect(mainFiles()).toEqual(['README.md', 'gambar.bin', 'src/b.txt']);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('halo dunia');
    expect(git(repo, 'branch', '--list', `ws/${t.id}`)).toBe('');
    expect(existsSync(t.wt)).toBe(false);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(repo, 'log', '-1', '--format=%s')).toContain('Ubah README dan rapikan src');
    expect((await db.query(`select action from activity where action = 'review.approve'`)).rowCount).toBe(1);
    expect((await api('POST', `/tasks/${t.id}/review/approve`)).status).toBe(409);
  });

  it('menolak: perubahan tidak masuk branch utama, tapi juga tidak dihapus', async () => {
    const t = await task('Tambah file yang salah', (d) => put(d, 'salah.txt', 'jangan masuk\n'));
    const before = git(repo, 'rev-parse', 'HEAD');
    const rejected = await api('POST', `/tasks/${t.id}/review/reject`, { body: { note: 'bukan ini yang diminta' } });
    expect(rejected.status).toBe(200);
    expect(rejected.data).toMatchObject({ state: 'rejected', decisions: [{ decision: 'rejected', note: 'bukan ini yang diminta', by: 'mike', merged_commit: null }] });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(mainFiles()).toEqual(['README.md', 'src/a.txt']);
    expect(git(repo, 'branch', '--list', `ws/${t.id}`)).toBe('');
    expect(git(repo, 'branch', '--list', `rejected/${t.id}`)).toContain(`rejected/${t.id}`);
    expect(git(repo, 'ls-tree', '--name-only', `rejected/${t.id}`)).toContain('salah.txt');
    expect(existsSync(t.wt)).toBe(false);
    expect((await api('POST', `/tasks/${t.id}/review/approve`)).status).toBe(409);
    expect((await api('POST', `/tasks/${t.id}/review/reject`, { body: {} })).status).toBe(409);
    expect(mainFiles()).toEqual(['README.md', 'src/a.txt']);
  });

  it('minta revisi: agent yang sama lanjut, lalu review dibuka lagi', async () => {
    const t = await task('Ubah README', (d) => put(d, 'README.md', 'versi satu\nbaris dua\nbaris tiga\n'));
    const asked = await api('POST', `/tasks/${t.id}/review/revision`, { body: { note: 'tambahkan baris penutup' } });
    expect(asked.status).toBe(200);
    expect(asked.data.state).toBe('waiting');
    expect(asked.data.decisions[0]).toMatchObject({ decision: 'revision', note: 'tambahkan baris penutup' });
    const again = (await api('POST', '/worker/claim', { token: worker })).data.task;
    expect(again.id).toBe(t.id);
    expect(again.answer).toContain('tambahkan baris penutup');
    put(t.wt, 'README.md', 'versi satu\nbaris dua\nbaris tiga\npenutup\n');
    git(t.wt, 'add', '-A'); git(t.wt, 'commit', '-q', '-m', 'revisi');
    await api('POST', `/tasks/${t.id}/report`, { token: worker, body: { status: 'completed', result: 'sudah direvisi' } });
    const r = (await api('GET', `/tasks/${t.id}/review`)).data;
    expect(r).toMatchObject({ state: 'pending', files: [{ path: 'README.md', status: 'M', additions: 2, deletions: 1 }] });
    expect(r.decisions.map((d: any) => d.decision)).toEqual(['revision']);
    expect((await api('POST', `/tasks/${t.id}/review/approve`)).data.state).toBe('approved');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('penutup');
    expect((await api('POST', `/tasks/${t.id}/review/revision`, { body: { note: 'terlambat' } })).status).toBe(409);
  });

  it('konflik dengan branch utama: penggabungan dibatalkan dan branch utama tetap bersih', async () => {
    const t = await task('Ubah baris dua', (d) => put(d, 'README.md', 'halo\nUBAHAN AGENT\nbaris tiga\n'));
    put(repo, 'README.md', 'halo\nUBAHAN MIKE\nbaris tiga\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'ubahan di main');
    const before = git(repo, 'rev-parse', 'HEAD');
    const res = await api('POST', `/tasks/${t.id}/review/approve`);
    expect(res.status).toBe(409);
    expect(res.data.error.message).toContain('konflik');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('UBAHAN MIKE');
    expect(git(repo, 'branch', '--list', `ws/${t.id}`)).toContain(`ws/${t.id}`);
    expect((await api('GET', `/tasks/${t.id}/review`)).data).toMatchObject({ state: 'pending', decisions: [] });
  });

  it('folder project yang kotor memblokir setuju, dan tidak ada yang berubah', async () => {
    const t = await task('Tambah file', (d) => put(d, 'baru.txt', 'x\n'));
    put(repo, 'catatan-lokal.txt', 'belum di-commit\n');
    const r = (await api('GET', `/tasks/${t.id}/review`)).data;
    expect(r).toMatchObject({ state: 'pending', can_approve: false });
    expect(r.blocker).toContain('belum di-commit');
    expect((await api('POST', `/tasks/${t.id}/review/approve`)).status).toBe(409);
    expect(mainFiles()).toEqual(['README.md', 'src/a.txt']);
    rmSync(join(repo, 'catatan-lokal.txt'));
    expect((await api('POST', `/tasks/${t.id}/review/approve`)).data.state).toBe('approved');
  });

  it('memperingatkan file yang mirip secret tanpa membocorkan nilainya, dan menyamarkannya di diff', async () => {
    const t = await task('Tambah konfigurasi', (d) => { put(d, 'config.txt', `url=http://contoh.test\ntoken=${FAKE_TOKEN}\n`); put(d, 'aman.txt', 'biasa\n'); });
    const res = await api('GET', `/tasks/${t.id}/review`);
    expect(res.data.warnings).toEqual([{ path: 'config.txt', reason: 'Mirip token GitHub' }]);
    expect(JSON.stringify(res.data)).not.toContain(FAKE_TOKEN);
    const diff = (await api('GET', `/tasks/${t.id}/review/diff?file=config.txt`)).data;
    expect(diff.diff).toContain('url=http://contoh.test');
    expect(diff.diff).toContain('«disamarkan»');
    expect(diff.diff).not.toContain(FAKE_TOKEN);
    expect((await db.query(`select count(*)::int n from activity where detail like '%ghp_%' or target like '%ghp_%'`)).rows[0].n).toBe(0);
  });

  it('judul task dan nama file yang berisi karakter shell tidak dijalankan', async () => {
    const evil = `perbaiki $(touch ${tmp}/PWNED1) \`touch ${tmp}/PWNED2\` 'x' "y"`;
    const odd = `a b;touch ${'PWNED3'}.txt`;
    const t = await task(evil, (d) => put(d, odd, 'isi\n'));
    const diff = (await api('GET', `/tasks/${t.id}/review/diff?file=${encodeURIComponent(odd)}`)).data;
    expect(diff.diff).toContain('+isi');
    const done = await api('POST', `/tasks/${t.id}/review/approve`);
    expect(done.status).toBe(200);
    expect(git(repo, 'log', '-1', '--format=%s')).toContain('$(touch');
    for (const f of ['PWNED1', 'PWNED2']) expect(existsSync(join(tmp, f))).toBe(false);
    for (const dir of [repo, process.cwd(), tmp]) expect(existsSync(join(dir, 'PWNED3.txt'))).toBe(false);
    expect(existsSync(join(repo, odd))).toBe(true);
  });

  it('keadaan yang tidak bisa direview dijelaskan, bukan error mentah', async () => {
    const plain = (await api('POST', '/tasks', { body: { title: 'Tanpa review', project: 'demo' } })).data;
    expect(plain.review).toBe(false);
    expect((await api('GET', `/tasks/${plain.id}/review`)).status).toBe(404);
    expect((await api('POST', '/tasks', { body: { title: 'Review tanpa project', review: true } })).status).toBe(400);
    expect((await api('POST', '/tasks', { body: { title: 'Project ngawur', project: 'A/../b', review: true } })).status).toBe(400);

    mkdirSync(join(ws, 'projects', 'bukan-repo'), { recursive: true });
    const nr = await api('POST', '/tasks', { body: { title: 'Di folder biasa', project: 'bukan-repo', review: true } });
    await api('POST', '/worker/claim', { token: worker }); // plain
    await api('POST', '/worker/claim', { token: worker }); // nr
    await api('POST', `/tasks/${nr.data.id}/report`, { token: worker, body: { status: 'completed', result: 'x' } });
    expect((await api('GET', `/tasks/${nr.data.id}/review`)).data).toMatchObject({ state: 'unavailable' });
    expect((await api('GET', `/tasks/${nr.data.id}/review`)).data.message).toContain('bukan repo git');

    const gone = await task('Branch hilang', (d) => put(d, 'x.txt', 'x\n'));
    git(repo, 'worktree', 'remove', '--force', gone.wt); git(repo, 'branch', '-D', `ws/${gone.id}`);
    expect((await api('GET', `/tasks/${gone.id}/review`)).data).toMatchObject({ state: 'unavailable' });
    expect((await api('POST', `/tasks/${gone.id}/review/approve`)).status).toBe(409);

    const nochange = await task('Tidak mengubah apa pun', () => undefined);
    expect((await api('GET', `/tasks/${nochange.id}/review`)).data).toMatchObject({ state: 'pending', can_approve: false, files: [] });
  });

  it('hanya pemilik: client dengan semua scope dan permintaan tanpa login ditolak', async () => {
    const t = await task('Rahasia project', (d) => put(d, 'x.txt', 'x\n'));
    const all = await client('semua', ['tasks:read', 'tasks:write', 'tasks:work', 'modules:read', 'activity:read', 'secrets:request', 'machines:read', 'library:read']);
    for (const [m, p] of [['GET', ''], ['GET', '/diff?file=x.txt'], ['POST', '/approve'], ['POST', '/reject'], ['POST', '/revision']] as const) {
      const body = p === '/revision' ? { note: 'catatan revisi' } : p === '/reject' ? {} : undefined;
      expect((await api(m, `/tasks/${t.id}/review${p}`, { token: all, body })).status).toBe(403);
      expect((await api(m, `/tasks/${t.id}/review${p}`, { anon: true, body })).status).toBe(401);
    }
    expect(mainFiles()).toEqual(['README.md', 'src/a.txt']);
    expect(git(repo, 'branch', '--list', `ws/${t.id}`)).toContain(`ws/${t.id}`);
  });
});
