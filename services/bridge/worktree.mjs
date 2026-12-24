// Git untuk task yang minta review: folder kerja terpisah di branch ws/<task-id>, dan satu commit di akhir.
// Dipisah dari bridge.mjs supaya bisa diuji dengan git asli tanpa menjalankan bridge.
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const lastLine = (text) => text.trim().split('\n').at(-1);

/** `run(cmd, args)` mengembalikan { ok, stdout, stderr }. `root` adalah folder agent-workspace. */
export function createWorktrees(run, root) {
  /** Folder kerja terpisah di branch ws/<task-id>, supaya perubahan tidak menyentuh branch utama sebelum disetujui. */
  async function prepareReview(task, project) {
    if (!project) throw new Error('Review butuh project');
    const repo = join(root, 'projects', project);
    if (!existsSync(repo) || !(await run('git', ['-C', repo, 'rev-parse', '--is-inside-work-tree'])).ok) {
      throw new Error(`Project ${project} belum berupa repo git, jadi perubahannya tidak bisa direview`);
    }
    const worktree = join(root, 'worktrees', project, task.id);
    const branch = `ws/${task.id}`;
    if (!existsSync(worktree)) {
      mkdirSync(dirname(worktree), { recursive: true });
      const exists = (await run('git', ['-C', repo, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`])).ok;
      const made = await run('git', ['-C', repo, 'worktree', 'add', ...(exists ? [worktree, branch] : ['-b', branch, worktree])]);
      if (!made.ok) throw new Error(`Branch review tidak bisa dibuat: ${lastLine(made.stderr)}`);
    }
    return { worktree, branch };
  }

  /** Semua yang dikerjakan agent masuk satu commit, supaya review membaca satu branch yang utuh. */
  async function commitWork(id, job) {
    const git = (...args) => run('git', ['-C', job.worktree, ...args]);
    const dirty = await git('status', '--porcelain');
    if (!dirty.ok) throw new Error(lastLine(dirty.stderr) || 'git status gagal');
    if (!dirty.stdout.trim()) return false;
    const added = await git('add', '-A');
    const made = added.ok && await git('-c', `user.name=${job.harness}`, '-c', `user.email=${job.harness}@workspace.local`, 'commit', '-q', '-m', `task ${id.slice(0, 8)}: perubahan dari ${job.harness}`);
    if (!added.ok || !made.ok) throw new Error(lastLine((made.stderr ?? added.stderr)) || 'commit gagal');
    return true;
  }

  return { prepareReview, commitWork };
}
