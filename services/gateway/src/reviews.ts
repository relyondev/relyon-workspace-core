import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import type { ExecOptions } from './machines.js';
import type { Task, Tasks } from './tasks.js';

/**
 * Review perubahan (3.4). Task dengan review = true bekerja di branch ws/<task-id> dalam worktree sendiri
 * (dibuat bridge). Gateway membaca perubahannya lewat git di machine, dan hanya pemilik yang bisa
 * menggabungkannya ke branch utama project. Semua perintah di sini teks tetap; nilai dari luar
 * (project, ID task, nama file) lolos pola ketat atau harus ada di daftar yang diberikan git sendiri.
 */
export type Exec = (command: string, opts?: ExecOptions) => Promise<string>;
export type FileChange = { path: string; status: 'A' | 'M' | 'D' | 'T'; additions: number | null; deletions: number | null };
export type Warning = { path: string; reason: string };
export type ReviewState = 'waiting' | 'pending' | 'approved' | 'rejected' | 'unavailable';
type Decision = { decision: 'approved' | 'rejected' | 'revision'; note: string; by: string; at: Date; merged_commit: string | null };

export const MAX_DIFF = 200_000;
const SCAN_MAX = 400_000;
const MAX_FILES = 500;
const PROJECT = /^[a-z0-9][a-z0-9-]{0,59}$/;
const ROOT_OK = /^(\$HOME)?\/[A-Za-z0-9_./-]+$/;

/** Kutip satu argumen untuk shell: aman untuk apa pun isinya, termasuk tanda kutip dan `$(...)`. */
export const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

// Nilai yang cocok pola ini disamarkan di tampilan diff. Pola umum "password = ..." hanya jadi peringatan,
// karena terlalu sering salah kena kode biasa.
const TOKENS: [string, RegExp][] = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['token GitHub', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g],
  ['API key', /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ['token Slack', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g],
];
export const ASSIGNED = /\b(password|passwd|secret|api[_-]?key|token)\b\s*[:=]\s*['"]?[A-Za-z0-9/+_.-]{12,}/i;
const MASK = '«disamarkan»';

export function maskSecrets(text: string): string {
  return TOKENS.reduce((out, [, re]) => out.replace(re, MASK), text);
}

/** Dari keluaran `git diff -U0`: file mana yang menambahkan sesuatu yang mirip secret. Nilainya tidak ikut. */
export function scanSecrets(diff: string): Warning[] {
  const found = new Map<string, string>();
  let file = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.slice(4).replace(/^"?b\//, '').replace(/"$/, ''); continue; }
    if (!line.startsWith('+') || !file || found.has(file)) continue;
    const hit = TOKENS.find(([, re]) => { re.lastIndex = 0; return re.test(line); });
    if (hit) found.set(file, `Mirip ${hit[0]}`);
    else if (ASSIGNED.test(line)) found.set(file, 'Mirip secret yang ditulis langsung di kode');
  }
  return [...found].map(([path, reason]) => ({ path, reason }));
}

type Summary = { state: 'ok'; base: string; ahead: number; dirty: boolean; files: FileChange[]; warnings: Warning[] } | { state: 'unavailable'; reason: string };
const WHY: Record<string, string> = {
  'no-project': 'Folder project tidak ada di machine.',
  'no-repo': 'Project ini bukan repo git, jadi perubahannya tidak bisa direview.',
  detached: 'Project sedang tidak berada di sebuah branch, jadi tidak jelas mana branch utamanya.',
  'no-branch': 'Branch perubahan task ini tidak ditemukan. Mungkin sudah digabung atau dihapus di luar dashboard.',
};

export function parseSummary(out: string): Summary {
  // Penanda hanya dibaca dari bagian kepala, supaya nama file atau isi diff tidak bisa memalsukannya.
  const cut = out.indexOf('@@numstat\n');
  const kv = Object.fromEntries([...(cut < 0 ? out : out.slice(0, cut)).matchAll(/^@@([a-z]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!.trim()]));
  if (kv.state && kv.state !== 'ok') return { state: 'unavailable', reason: WHY[kv.state] ?? 'Perubahan task ini tidak bisa dibaca.' };
  if (kv.state !== 'ok' || !kv.base) throw new AppError('internal', 'Machine menjawab dengan data yang tidak lengkap.');
  const body = out.slice(out.indexOf('@@numstat\n') + '@@numstat\n'.length);
  const [numstat = '', rest = ''] = body.split('\n@@names\n');
  const [names = '', scan = ''] = rest.split('\n@@scan\n');
  const counts = new Map<string, [number | null, number | null]>();
  for (const rec of numstat.split('\0').filter(Boolean)) {
    const [a, d, ...p] = rec.split('\t');
    counts.set(p.join('\t'), [a === '-' ? null : Number(a), d === '-' ? null : Number(d)]);
  }
  const tokens = names.split('\0');
  const files: FileChange[] = [];
  for (let i = 0; i + 1 < tokens.length && files.length < MAX_FILES; i += 2) {
    const status = tokens[i]!.trim()[0] as FileChange['status'];
    const path = tokens[i + 1]!;
    if (!status || !path || !'AMDT'.includes(status)) continue;
    const [additions = null, deletions = null] = counts.get(path) ?? [];
    files.push({ path, status, additions, deletions });
  }
  return { state: 'ok', base: kv.base, ahead: Number(kv.ahead ?? 0), dirty: kv.dirty !== '0', files, warnings: scanSecrets(scan) };
}

export function createReviews(db: Db, tasks: Tasks, log: ActivityLog, exec: Exec, opts: { root?: string } = {}) {
  const root = opts.root ?? '$HOME/workspace';

  /** Variabel shell yang dipakai semua perintah. Isinya hanya nilai yang sudah lolos pola. */
  function vars(task: Task): string {
    // Diperiksa saat dipakai, bukan saat start, supaya nilai env yang aneh tidak menjatuhkan gateway.
    if (!ROOT_OK.test(root)) throw new AppError('internal', 'AGENT_WORKSPACE untuk review tidak valid.');
    if (!task.project || !PROJECT.test(task.project)) throw new AppError('conflict', 'Task ini tidak punya project, jadi tidak ada yang direview.');
    return `R="${root}"; P="$R/projects/${task.project}"; W="$R/worktrees/${task.project}/${task.id}"; B="ws/${task.id}"; ID="${task.id}"`;
  }
  const HEAD = `cd "$P" 2>/dev/null || { echo '@@state=no-project'; exit 0; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo '@@state=no-repo'; exit 0; }
BASE=$(git symbolic-ref --short -q HEAD) || { echo '@@state=detached'; exit 0; }
git rev-parse --verify -q "refs/heads/$B" >/dev/null || { echo '@@state=no-branch'; exit 0; }`;

  async function forTask(id: string): Promise<Task> {
    const task = await tasks.get(id);
    if (!task.review) throw new AppError('not_found', 'Task ini tidak meminta review.');
    return task;
  }
  const decisions = async (id: string) => (await db.query<Decision>('select decision, note, by, at, merged_commit from task_reviews where task_id = $1 order by id desc limit 20', [id])).rows;

  async function summary(task: Task): Promise<Summary> {
    const out = await exec(`${vars(task)}
${HEAD}
echo '@@state=ok'; echo "@@base=$BASE"; echo "@@ahead=$(git rev-list --count "$BASE..$B")"; echo "@@dirty=$(git status --porcelain | wc -l)"
echo '@@numstat'
git -c core.quotepath=off diff --no-renames --numstat -z "$BASE...$B"
printf '\\n@@names\\n'
git -c core.quotepath=off diff --no-renames --name-status -z "$BASE...$B"
printf '\\n@@scan\\n'
git -c core.quotepath=off diff --no-renames --no-color -U0 "$BASE...$B" | grep -aE '^(\\+\\+\\+ |\\+[^+])' | head -c ${SCAN_MAX}`, { timeout: 30_000, max: SCAN_MAX + 100_000 });
    return parseSummary(out);
  }

  async function view(task: Task) {
    const history = await decisions(task.id);
    const last = history[0];
    const base = { task_id: task.id, project: task.project, branch: `ws/${task.id}`, base: null as string | null, files: [] as FileChange[], warnings: [] as Warning[], decisions: history, can_approve: false, blocker: null as string | null };
    if (last?.decision === 'approved') return { ...base, state: 'approved' as ReviewState, message: 'Perubahan sudah digabung ke branch utama.' };
    if (last?.decision === 'rejected') return { ...base, state: 'rejected' as ReviewState, message: 'Perubahan ditolak dan tidak masuk branch utama. Branch-nya disimpan sebagai rejected/<id>.' };
    if (task.status !== 'completed') return { ...base, state: 'waiting' as ReviewState, message: task.status === 'failed' || task.status === 'cancelled' ? 'Task tidak selesai, jadi belum ada yang bisa direview.' : 'Agent belum selesai. Review bisa dilakukan setelah task selesai.' };
    const sum = await summary(task);
    if (sum.state === 'unavailable') return { ...base, state: 'unavailable' as ReviewState, message: sum.reason };
    const blocker = sum.dirty ? 'Folder project punya perubahan yang belum di-commit. Bersihkan dulu supaya penggabungan aman.' : sum.ahead === 0 ? 'Agent tidak membuat perubahan apa pun.' : null;
    return { ...base, state: 'pending' as ReviewState, message: null, base: sum.base, files: sum.files, warnings: sum.warnings, can_approve: !blocker, blocker };
  }

  return {
    get: async (id: string) => view(await forTask(id)),

    async diff(id: string, file: string) {
      const task = await forTask(id);
      const sum = await summary(task);
      if (sum.state === 'unavailable') throw new AppError('conflict', sum.reason);
      const change = sum.files.find((f) => f.path === file);
      if (!change || /[\x00-\x1f\x7f]/.test(file)) throw new AppError('not_found', 'File ini tidak ada di perubahan task.');
      if (change.additions === null) return { path: file, diff: '', truncated: false, binary: true };
      const out = await exec(`${vars(task)}
${HEAD}
git -c core.quotepath=off diff --no-renames --no-color -U3 "$BASE...$B" -- ${shq(file)}`, { timeout: 30_000, max: MAX_DIFF + 10_000 });
      const truncated = out.length > MAX_DIFF;
      return { path: file, diff: maskSecrets(truncated ? out.slice(0, MAX_DIFF) : out), truncated, binary: false };
    },

    /** Menggabungkan ke branch utama. Kalau ada konflik, penggabungan dibatalkan dan branch utama tidak berubah. */
    async approve(id: string, by: string) {
      const task = await forTask(id);
      const now = await view(task);
      if (now.state !== 'pending') throw new AppError('conflict', now.message ?? 'Task ini belum bisa disetujui.');
      if (!now.can_approve) throw new AppError('conflict', now.blocker ?? 'Perubahan ini belum bisa digabung.');
      const title = task.title.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 100);
      const out = await exec(`${vars(task)}
${HEAD}
[ -z "$(git status --porcelain)" ] || { echo '@@err=dirty'; exit 0; }
if git -c user.name=Workspace -c user.email=workspace@localhost merge --no-ff -m ${shq(`${title} (task ${task.id.slice(0, 8)}, review disetujui)`)} "$B" >/dev/null 2>&1; then
  echo "@@merged=$(git rev-parse HEAD)"
  git worktree remove --force "$W" >/dev/null 2>&1
  git branch -d "$B" >/dev/null 2>&1
else
  git merge --abort >/dev/null 2>&1
  echo '@@err=conflict'
fi`, { timeout: 60_000 });
      const merged = /^@@merged=([0-9a-f]{7,64})$/m.exec(out)?.[1];
      if (!merged) {
        const err = /^@@err=(\w+)$/m.exec(out)?.[1];
        const why = err === 'conflict' ? 'Ada konflik dengan branch utama. Penggabungan dibatalkan dan branch utama tidak berubah. Minta revisi supaya agent menyelesaikan konfliknya.'
          : err === 'dirty' ? 'Folder project punya perubahan yang belum di-commit.' : WHY[/^@@state=(\S+)$/m.exec(out)?.[1] ?? ''] ?? 'Penggabungan gagal.';
        throw new AppError('conflict', why);
      }
      await db.query(`insert into task_reviews (task_id, decision, by, merged_commit) values ($1, 'approved', $2, $3)`, [id, by, merged]);
      await log.write({ actor: by, action: 'review.approve', target: id, detail: task.title });
      return view(task);
    },

    /** Menolak tidak menghapus apa pun: branch diganti nama menjadi rejected/<id>, folder kerjanya dibuang. */
    async reject(id: string, note: string, by: string) {
      const task = await forTask(id);
      const now = await view(task);
      if (now.state !== 'pending' && now.state !== 'unavailable') throw new AppError('conflict', now.message ?? 'Task ini belum bisa ditolak.');
      const out = await exec(`${vars(task)}
cd "$P" 2>/dev/null || { echo '@@state=no-project'; exit 0; }
git worktree remove --force "$W" >/dev/null 2>&1
if git rev-parse --verify -q "refs/heads/$B" >/dev/null; then git branch -m "$B" "rejected/$ID" >/dev/null 2>&1 && echo '@@ok' || echo '@@err=branch'; else echo '@@ok'; fi`, { timeout: 30_000 });
      if (!/^@@ok$/m.test(out)) throw new AppError('conflict', 'Branch perubahan tidak bisa ditandai ditolak.');
      await db.query(`insert into task_reviews (task_id, decision, note, by) values ($1, 'rejected', $2, $3)`, [id, note, by]);
      await log.write({ actor: by, action: 'review.reject', target: id, detail: task.title });
      return view(task);
    },

    /** Revisi = melanjutkan percakapan dengan agent yang sama, di branch yang sama. */
    async revise(id: string, note: string, by: string) {
      const task = await forTask(id);
      const now = await view(task);
      if (now.state !== 'pending') throw new AppError('conflict', now.message ?? 'Task ini belum bisa diminta revisi.');
      await tasks.followUp(id, `Revisi dari review Mike: ${note}\nLanjutkan di branch dan folder kerja yang sama, lalu tutup dengan ringkasan perubahan.`, by);
      await db.query(`insert into task_reviews (task_id, decision, note, by) values ($1, 'revision', $2, $3)`, [id, note, by]);
      await log.write({ actor: by, action: 'review.revision', target: id, detail: task.title });
      return view(await tasks.get(id));
    },
  };
}
export type Reviews = ReturnType<typeof createReviews>;
