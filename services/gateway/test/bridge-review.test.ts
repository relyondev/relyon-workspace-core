import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error modul bridge adalah .mjs tanpa tipe
import { createWorktrees } from '../../bridge/worktree.mjs';

// Git asli di folder sementara, tanpa Postgres dan tanpa menjalankan bridge.
const run = (cmd: string, args: string[]) => new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
  const child = execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: !err, stdout, stderr }));
  child.stdin?.end();
});
const ID = '0022e692-9b6a-48a4-9b4c-7a24c55cb1e2';

describe('git untuk task review di bridge', () => {
  let tmp = ''; let root = ''; let repo = '';
  let w: { prepareReview: (t: { id: string }, p: string | null) => Promise<{ worktree: string; branch: string }>; commitWork: (id: string, job: { worktree: string; harness: string }) => Promise<boolean> };
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Uji', '-c', 'user.email=uji@example.test', ...args], { encoding: 'utf8' }).trim();
  const put = (dir: string, file: string, text: string) => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), text); };

  beforeEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = mkdtempSync(join(tmpdir(), 'ws-bridge-'));
    root = join(tmp, 'ws');
    repo = join(root, 'projects', 'demo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    put(repo, 'README.md', 'halo\n');
    put(repo, '.gitignore', '.env\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'awal');
    w = createWorktrees(run, root);
  });
  afterAll(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

  it('menyiapkan branch ws/<id> di folder kerja terpisah, dari posisi branch utama sekarang', async () => {
    const { worktree, branch } = await w.prepareReview({ id: ID }, 'demo');
    expect(branch).toBe(`ws/${ID}`);
    expect(worktree).toBe(join(root, 'worktrees', 'demo', ID));
    expect(existsSync(join(worktree, 'README.md'))).toBe(true);
    expect(git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(`ws/${ID}`);
    expect(git(worktree, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'main'));
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    // dipanggil lagi untuk task yang sama (misalnya bridge restart): memakai folder yang ada
    expect((await w.prepareReview({ id: ID }, 'demo')).worktree).toBe(worktree);
  });

  it('memulihkan folder kerja yang hilang tanpa membuat branch baru', async () => {
    const first = await w.prepareReview({ id: ID }, 'demo');
    put(first.worktree, 'kerja.txt', 'x\n'); git(first.worktree, 'add', '-A'); git(first.worktree, 'commit', '-q', '-m', 'kerja');
    git(repo, 'worktree', 'remove', '--force', first.worktree);
    expect(existsSync(first.worktree)).toBe(false);
    const again = await w.prepareReview({ id: ID }, 'demo');
    expect(existsSync(join(again.worktree, 'kerja.txt'))).toBe(true);
  });

  it('menolak dengan pesan jelas kalau project tidak ada, bukan repo git, atau tidak disebut', async () => {
    await expect(w.prepareReview({ id: ID }, null)).rejects.toThrow('butuh project');
    await expect(w.prepareReview({ id: ID }, 'tidak-ada')).rejects.toThrow('belum berupa repo git');
    mkdirSync(join(root, 'projects', 'biasa'), { recursive: true });
    await expect(w.prepareReview({ id: ID }, 'biasa')).rejects.toThrow('belum berupa repo git');
    expect(existsSync(join(root, 'worktrees', 'biasa'))).toBe(false);
  });

  it('commit otomatis memuat file baru, ubahan, dan hapusan, tapi tidak file yang di-ignore', async () => {
    const { worktree } = await w.prepareReview({ id: ID }, 'demo');
    const job = { worktree, harness: 'claude' };
    expect(await w.commitWork(ID, job)).toBe(false);
    expect(git(worktree, 'rev-list', '--count', 'main..HEAD')).toBe('0');

    put(worktree, 'README.md', 'halo dunia\n');
    put(worktree, 'src/baru.txt', 'isi\n');
    put(worktree, '.env', 'RAHASIA=jangan-masuk\n');
    expect(await w.commitWork(ID, job)).toBe(true);
    expect(git(worktree, 'rev-list', '--count', 'main..HEAD')).toBe('1');
    expect(git(worktree, 'diff', '--name-status', 'main...HEAD').split('\n').sort()).toEqual(['A\tsrc/baru.txt', 'M\tREADME.md']);
    expect(git(worktree, 'log', '-1', '--format=%an <%ae>|%s')).toBe(`claude <claude@workspace.local>|task ${ID.slice(0, 8)}: perubahan dari claude`);
    expect(git(worktree, 'status', '--porcelain', '--ignored').trim()).toBe('!! .env');

    // commit kedua, misalnya setelah revisi: hanya yang baru
    rmSync(join(worktree, 'src/baru.txt'));
    expect(await w.commitWork(ID, job)).toBe(true);
    expect(git(worktree, 'rev-list', '--count', 'main..HEAD')).toBe('2');
    expect(git(worktree, 'diff', '--name-status', 'main...HEAD')).toBe('M\tREADME.md');
    // branch utama tidak tersentuh selama itu
    expect(git(repo, 'log', '--oneline', 'main').split('\n')).toHaveLength(1);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('commit tidak butuh identitas git di mesin, dan gagal dengan pesan kalau folder kerjanya rusak', async () => {
    const { worktree } = await w.prepareReview({ id: ID }, 'demo');
    put(worktree, 'a.txt', 'a\n');
    // HOME kosong dan tanpa konfigurasi global: identitas harus datang dari bridge
    const env = { ...process.env, HOME: tmp, XDG_CONFIG_HOME: tmp, GIT_CONFIG_NOSYSTEM: '1' };
    const isolated = (cmd: string, args: string[]) => new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => { execFile(cmd, args, { env }, (err, stdout, stderr) => resolve({ ok: !err, stdout, stderr })); });
    expect(await createWorktrees(isolated, root).commitWork(ID, { worktree, harness: 'codex' })).toBe(true);
    expect(git(worktree, 'log', '-1', '--format=%ae')).toBe('codex@workspace.local');
    await expect(w.commitWork(ID, { worktree: join(tmp, 'tidak-ada'), harness: 'codex' })).rejects.toThrow();
  });
});
