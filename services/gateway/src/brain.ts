import type { ActivityLog } from './activity.js';
import { AppError } from './errors.js';
import { ASSIGNED, maskSecrets, shq, type Exec } from './reviews.js';

/**
 * Brain Files (4.5). Hanya baca, dan hanya dua folder yang disetujui Mike. Folder dipilih lewat nama tetap, bukan path.
 * Symlink tidak pernah diikuti, dan aturan file rahasia yang sama dipakai untuk peta dan untuk membuka isi.
 */
export const BRAIN_ROOTS = ['projects', 'library'] as const;
export type BrainRoot = (typeof BRAIN_ROOTS)[number];
export type BrainEntry = { path: string; type: 'folder' | 'file'; size: number; modified_at: string };

const MAX_ENTRIES = 5000;
const MAX_TEXT = 256 * 1024;
const ROOT_OK = /^(\$HOME)?\/[A-Za-z0-9_./-]+$/;
/** Hasil build dan paket: bukan pengetahuan, dan terlalu banyak. */
const SKIP = ['.git', 'node_modules', '.next', 'dist', 'build', '.venv', 'venv', '__pycache__', 'target', '.cache', '.turbo'];
const SECRET = [
  /^\.env(?!\.(example|sample|template)$)/, /\.env$/, /^\.(ssh|aws|gnupg|docker|kube|azure|gcloud|netrc|npmrc|pypirc|pgpass|git-credentials|htpasswd|vault-token)$/,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg|age|ovpn|tfstate|tfvars)(\.|$)/, /^id_(rsa|dsa|ecdsa|ed25519)/,
  /(credential|kredensial|secret|rahasia|password|passwd|service[-_]?account)/, /(^|[-_.])(token|tokens|auth|oauth)\.(json|ya?ml|toml|txt|ini)$/,
];
export const isSecretPath = (path: string) => path.toLowerCase().split('/').some((s) => SECRET.some((re) => re.test(s)));
const isSkipped = (path: string) => path.split('/').some((s) => SKIP.includes(s));

/** Token yang dikenal, plus nilai di belakang "password = ..." yang memuat angka. */
export const maskText = (text: string) => maskSecrets(text).split('\n').map((l) => (ASSIGNED.test(l) ? l.replace(/\b(password|passwd|secret|api[_-]?key|token)(\s*[:=]\s*['"]?)(?=[^\s'"]*\d)[A-Za-z0-9/+_.-]{12,}/gi, '$1$2«disamarkan»') : l)).join('\n');

export function checkPath(path: string): string {
  const bad = !path || path.length > 1000 || /[\x00-\x1f\x7f\\]/.test(path) || path.split('/').some((s) => s === '' || s === '.' || s === '..');
  if (bad) throw new AppError('bad_request', 'Path file tidak valid.');
  // Jawaban sama dengan file yang tidak ada, supaya keberadaan file rahasia tidak bocor.
  if (isSecretPath(path) || isSkipped(path)) throw new AppError('not_found', 'File tidak ada, atau tidak boleh dibuka dari sini.');
  return path;
}

export function createBrain(exec: Exec, log: ActivityLog, opts: { root?: string } = {}) {
  const base = opts.root ?? '$HOME/workspace';
  const head = (root: BrainRoot) => {
    if (!ROOT_OK.test(base)) throw new AppError('internal', 'AGENT_WORKSPACE tidak valid.');
    // Folder akarnya sendiri juga tidak boleh berupa symlink ke tempat lain.
    return `LC_ALL=C.UTF-8; export LC_ALL; W=$(realpath -e -- "${base}" 2>/dev/null) || { echo '@@none'; exit 0; }
D="$W/${root}"; [ -d "$D" ] && [ ! -L "$D" ] && cd -- "$D" || { echo '@@none'; exit 0; }`;
  };
  /** Isi dikirim sebagai base64, supaya nama file atau isi tidak bisa memalsukan penanda. */
  const decode = (out: string): Buffer | null => {
    const m = /^@@ok\n([A-Za-z0-9+/=]*)\n@@end\s*$/.exec(out);
    if (m) return Buffer.from(m[1]!, 'base64');
    if (/^@@none\s*$/.test(out)) return null;
    throw new AppError('conflict', 'Machine menjawab dengan data yang tidak lengkap.');
  };

  async function one(root: BrainRoot) {
    const prune = SKIP.map((s) => `-name ${shq(s)}`).join(' -o ');
    const raw = decode(await exec(`${head(root)}
echo '@@ok'
find -P . -mindepth 1 \\( -type d \\( ${prune} \\) -prune \\) -o \\( -type d -o -type f \\) -printf '%y\\t%s\\t%T@\\t%P\\0' 2>/dev/null | head -z -n ${MAX_ENTRIES + 1} | base64 -w0
printf '\\n@@end\\n'`, { timeout: 20_000, max: 4_000_000 }));
    if (!raw) return { id: root, available: false, entries: [] as BrainEntry[], hidden: 0, truncated: false };
    const rows = raw.toString('utf8').split('\0').filter(Boolean).map((r) => /^([df])\t(\d+)\t([\d.]+)\t([\s\S]+)$/.exec(r)).filter((m) => !!m);
    const all = rows.slice(0, MAX_ENTRIES).map((m): BrainEntry => ({ path: m[4]!, type: m[1] === 'd' ? 'folder' : 'file', size: m[1] === 'd' ? 0 : Number(m[2]), modified_at: new Date(Number(m[3]) * 1000).toISOString() }));
    const entries = all.filter((e) => !isSecretPath(e.path) && !/[\x00-\x1f\x7f\\]/.test(e.path)).sort((a, b) => a.path.localeCompare(b.path));
    return { id: root, available: true, entries, hidden: all.length - entries.length, truncated: rows.length > MAX_ENTRIES };
  }

  return {
    map: async () => ({ roots: await Promise.all(BRAIN_ROOTS.map(one)) }),

    async read(root: BrainRoot, path: string, by: string) {
      const p = checkPath(path);
      // Path nyata harus persis sama dengan yang diminta: satu symlink di mana pun di jalurnya sudah cukup untuk ditolak.
      const raw = decode(await exec(`${head(root)}
P=${shq(p)}
[ -f "$P" ] && [ "$(realpath -e -- "$P" 2>/dev/null)" = "$D/$P" ] || { echo '@@none'; exit 0; }
echo '@@ok'
head -c ${MAX_TEXT + 1} -- "$P" 2>/dev/null | base64 -w0
printf '\\n@@end\\n'`, { timeout: 15_000, max: 600_000 }));
      if (!raw) throw new AppError('not_found', 'File tidak ada, atau tidak boleh dibuka dari sini.');
      await log.write({ actor: by, action: 'brain.read', target: root, detail: p });
      const truncated = raw.length > MAX_TEXT;
      if (raw.includes(0)) return { root, path: p, text: null, truncated, masked: false };
      const text = raw.subarray(0, MAX_TEXT).toString('utf8'); const shown = maskText(text);
      return { root, path: p, text: shown, truncated, masked: shown !== text };
    },
  };
}
export type Brain = ReturnType<typeof createBrain>;
