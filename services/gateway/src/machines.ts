import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import ssh2, { type Client, type ClientChannel, type SFTPWrapper } from 'ssh2';
import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import type { Vault } from './vault.js';

export const MAX_FILE = 25 * 1024 * 1024;
/** Batas default perintah SSH: 8 detik dan 20 KB keluaran. Review diff dan merge perlu lebih. */
export type ExecOptions = { timeout?: number; max?: number };
const IDLE_MS = 60_000;
type Row = { id: string; name: string; host: string; port: number; username: string; secret_id: string; fingerprint: string | null };
type Info = { status: 'online' | 'offline' | 'untrusted'; checked_at: Date; message: string | null; seen_fingerprint: string | null; uptime: string | null; memory: string | null; disk: string | null; logins: string[] };
type Live = { ready: Promise<Client>; timer?: NodeJS.Timeout };

class Untrusted extends Error { constructor(readonly fingerprint: string) { super('untrusted'); } }

// Constant text: nothing from a request is ever placed in a remote command.
const PROBE = `LC_ALL=C; uptime -p 2>/dev/null || uptime; echo '@@'; free -m 2>/dev/null | awk '/^Mem/{printf "%.1f dari %.1f GB\\n",$3/1024,$2/1024}'; echo '@@'; df -Ph / | awk 'NR==2{print $3" dari "$2" ("$5")"}'; echo '@@'; who`;

function sftpError(err: Error & { code?: number }): AppError {
  if (err.code === 2) return new AppError('not_found', 'File atau folder tidak ditemukan.');
  if (err.code === 3) return new AppError('forbidden', 'User SSH ini tidak punya izin.');
  if (err.code === 4) return new AppError('conflict', 'Server menolak. Folder mungkin masih berisi, atau nama sudah dipakai.');
  return new AppError('conflict', 'Operasi file gagal di server.');
}
const cleanPath = (path: string) => {
  if (!path.startsWith('/') || path.includes('\0')) throw new AppError('bad_request', 'Path harus lengkap, diawali /.');
  return posix.normalize(path).replace(/(.)\/$/, '$1');
};

export function createMachines(db: Db, vault: Vault, log: ActivityLog) {
  const live = new Map<string, Live>();
  const infos = new Map<string, Info>();

  async function row(id: string): Promise<Row> {
    const res = await db.query<Row>('select * from machines where id = $1', [id]);
    if (!res.rows[0]) throw new AppError('not_found', 'Machine tidak ditemukan.');
    return res.rows[0];
  }

  async function open(m: Row): Promise<Client> {
    const cred = await vault.credential(m.secret_id);
    return new Promise((resolve, reject) => {
      const client = new ssh2.Client();
      let refused: Untrusted | undefined;
      client
        .on('ready', () => resolve(client))
          .on('error', (err) => { reject(refused ?? err); });
      try {
        client.connect({
          host: m.host, port: m.port, username: m.username, readyTimeout: 8000, keepaliveInterval: 15_000,
          ...(cred.kind === 'ssh_key' ? { privateKey: cred.value } : { password: cred.value }),
          // The host is checked before any credential is sent.
          hostVerifier: (key: Buffer) => {
            const seen = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
            if (seen === m.fingerprint) return true;
            refused = new Untrusted(seen);
            return false;
          },
        });
      } catch {
        reject(new Error('Kunci SSH tidak bisa dibaca. Pakai private key tanpa passphrase.'));
      }
    });
  }

  function close(id: string) {
    const conn = live.get(id);
    live.delete(id);
    clearTimeout(conn?.timer);
    void conn?.ready.then((c) => c.end(), () => undefined);
  }

  async function connect(m: Row): Promise<Client> {
    let conn = live.get(m.id);
    if (!conn) { conn = { ready: open(m) }; live.set(m.id, conn); }
    const current = conn;
    try {
      const client = await current.ready;
      if (!current.timer) client.once('close', () => { if (live.get(m.id) === current) live.delete(m.id); });
      clearTimeout(current.timer);
      current.timer = setTimeout(() => close(m.id), IDLE_MS);
      current.timer.unref();
      return client;
    } catch (err) { if (live.get(m.id) === current) live.delete(m.id); throw err; }
  }

  function reason(err: unknown): string {
    const e = err as Error & { level?: string; code?: string };
    if (e.level === 'client-authentication') return 'Login SSH ditolak. Cek user dan kuncinya';
    if (e.code === 'ECONNREFUSED') return 'Port SSH menolak koneksi';
    if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return 'Alamat host tidak ditemukan';
    if (e.level === 'client-timeout' || e.code === 'ETIMEDOUT' || e.code === 'EHOSTUNREACH') return 'Tidak ada jawaban dari host';
    return e.message.startsWith('Kunci SSH') ? e.message : 'Koneksi SSH gagal';
  }

  function run(client: Client, command: string, opts: ExecOptions = {}): Promise<string> {
    const max = opts.max ?? 20_000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), opts.timeout ?? 8000);
      client.exec(command, (err, stream) => {
        if (err) { clearTimeout(timer); return reject(err); }
        let out = '';
        stream.on('data', (d: Buffer) => { if (out.length < max) out += d; }).on('close', () => { clearTimeout(timer); resolve(out); });
        stream.stderr.resume();
      });
    });
  }

  async function check(id: string): Promise<void> {
    const m = await row(id);
    const base = { checked_at: new Date(), message: null, seen_fingerprint: null, uptime: null, memory: null, disk: null, logins: [] };
    try {
      const [uptime, memory, disk, who] = (await run(await connect(m), PROBE)).split('@@').map((s) => s.trim());
      infos.set(id, { ...base, status: 'online', uptime: uptime?.replace(/^up /, '') || null, memory: memory || null, disk: disk || null, logins: (who ?? '').split('\n').filter(Boolean).slice(0, 20) });
    } catch (err) {
      if (err instanceof Untrusted) infos.set(id, { ...base, status: 'untrusted', seen_fingerprint: err.fingerprint, message: m.fingerprint ? 'Identitas host BERUBAH sejak terakhir dipercaya' : 'Host baru, belum dikonfirmasi' });
      else infos.set(id, { ...base, status: 'offline', message: reason(err) });
    }
  }

  async function list() {
    const res = await db.query<Row & { secret_name: string }>(`select m.*, s.project || '/' || s.name as secret_name from machines m join secrets s on s.id = m.secret_id order by m.name`);
    return res.rows.map((m) => {
      const i = infos.get(m.id);
      return {
        id: m.id, name: m.name, host: m.host, port: m.port, username: m.username, secret_id: m.secret_id, secret_name: m.secret_name, fingerprint: m.fingerprint,
        status: i?.status ?? ('unchecked' as const), message: i?.message ?? null, seen_fingerprint: i?.seen_fingerprint ?? null, checked_at: i?.checked_at ?? null,
        uptime: i?.uptime ?? null, memory: i?.memory ?? null, disk: i?.disk ?? null, logins: i?.logins ?? [],
      };
    });
  }
  const one = async (id: string) => (await list()).find((m) => m.id === id)!;

  async function sftp<T>(id: string, fn: (s: SFTPWrapper) => Promise<T>): Promise<T> {
    const { m, fail } = await session(id);
    const client = await connect(m).catch((err) => { throw fail(err); });
    const s = await new Promise<SFTPWrapper>((ok, no) => client.sftp((err, v) => (err ? no(new AppError('conflict', 'Server ini tidak menyediakan SFTP.')) : ok(v))));
    try { return await fn(s); } catch (err) { throw err instanceof AppError ? err : sftpError(err as Error); } finally { s.end(); }
  }
  async function session(id: string): Promise<{ m: Row; fail: (err: unknown) => AppError }> {
    const m = await row(id);
    return { m, fail: (err) => new AppError('conflict', err instanceof Untrusted ? 'Identitas host belum dipercaya. Konfirmasi di menu Machine.' : `${reason(err)}.`) };
  }
  const call = <T>(fn: (cb: (err: Error | null | undefined, v: T) => void) => void) => new Promise<T>((ok, no) => fn((err, v) => (err ? no(err) : ok(v))));

  return {
    list, check,
    checkAll: async () => { const res = await db.query('select id from machines'); await Promise.all(res.rows.map((r) => check(r.id).catch(() => undefined))); },
    closeAll: () => { for (const id of live.keys()) close(id); },

    async create(input: { name: string; host: string; port: number; username: string; secret_id: string }, by: string) {
      const secret = await db.query(`select 1 from secrets where id = $1 and kind in ('ssh_key','password')`, [input.secret_id]);
      if (!secret.rowCount) throw new AppError('bad_request', 'Pilih secret berjenis SSH key atau password.');
      try {
        const res = await db.query('insert into machines (name, host, port, username, secret_id) values ($1,$2,$3,$4,$5) returning id', [input.name, input.host, input.port, input.username, input.secret_id]);
        await log.write({ actor: by, action: 'machine.create', target: res.rows[0].id, detail: `${input.name}, ${input.username}@${input.host}:${input.port}` });
        await check(res.rows[0].id);
        return one(res.rows[0].id);
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new AppError('conflict', `Machine "${input.name}" sudah ada.`);
        throw err;
      }
    },
    async trust(id: string, fingerprint: string, by: string) {
      const m = await row(id);
      if (infos.get(id)?.seen_fingerprint !== fingerprint) throw new AppError('conflict', 'Fingerprint tidak sama dengan yang terakhir terlihat. Cek ulang dulu.');
      await db.query('update machines set fingerprint = $2 where id = $1', [id, fingerprint]);
      close(id);
      await log.write({ actor: by, action: 'machine.trust', target: id, detail: `${m.name} ${fingerprint}` });
      await check(id);
      return one(id);
    },
    async recheck(id: string) { await check(id); return one(id); },
    async remove(id: string, by: string) {
      const m = await row(id);
      await db.query('delete from machines where id = $1', [id]);
      close(id); infos.delete(id);
      await log.write({ actor: by, action: 'machine.delete', target: id, detail: m.name });
    },

    /** Callers pass fixed commands with validated values only. */
    async exec(id: string, command: string, opts?: ExecOptions): Promise<string> {
      const { m, fail } = await session(id);
      const client = await connect(m).catch((err) => { throw fail(err); });
      return run(client, command, opts);
    },
    /** A terminal gets its own SSH connection, so the shared one can still idle out. */
    async shell(id: string, command: string, size: { cols: number; rows: number }): Promise<{ client: Client; channel: ClientChannel }> {
      const { m, fail } = await session(id);
      const client = await open(m).catch((err) => { throw fail(err); });
      const channel = await call<ClientChannel>((cb) => client.exec(command, { pty: { term: 'xterm-256color', ...size } as never }, cb as never)).catch(() => { client.end(); throw new AppError('conflict', 'Server menolak membuka terminal.'); });
      return { client, channel };
    },
    async containers(id: string) {
      const out = await this.exec(id, `if command -v docker >/dev/null; then docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' 2>&1 || echo '@@gagal'; else echo '@@kosong'; fi`);
      if (out.includes('@@kosong')) return [];
      if (out.includes('@@gagal')) throw new AppError('conflict', 'User SSH ini tidak punya akses Docker.');
      return out.split('\n').filter(Boolean).map((l) => { const [name, image, status] = l.split('\t'); return { name: name!, image: image ?? '', status: status ?? '' }; });
    },

    files: (id: string, path?: string) => sftp(id, async (s) => {
      const dir = path ? cleanPath(path) : await call<string>((cb) => s.realpath('.', cb));
      const items = await call<{ filename: string; attrs: ssh2.Stats }[]>((cb) => s.readdir(dir, cb as never));
      const entries = items.map((i) => ({
        name: i.filename, type: i.attrs.isDirectory() ? ('folder' as const) : i.attrs.isSymbolicLink() ? ('link' as const) : ('file' as const),
        size: i.attrs.size, modified_at: new Date(i.attrs.mtime * 1000), mode: (i.attrs.mode & 0o777).toString(8).padStart(3, '0'),
      }));
      entries.sort((a, b) => Number(b.type === 'folder') - Number(a.type === 'folder') || a.name.localeCompare(b.name));
      return { path: dir, entries: entries.slice(0, 2000), truncated: entries.length > 2000 };
    }),

    read: (id: string, path: string, by: string) => sftp(id, async (s) => {
      const p = cleanPath(path);
      const stat = await call<ssh2.Stats>((cb) => s.stat(p, cb));
      if (!stat.isFile()) throw new AppError('bad_request', 'Ini bukan file biasa.');
      if (stat.size > MAX_FILE) throw new AppError('bad_request', 'File lebih dari 25 MB. Ambil lewat terminal.');
      const data = await call<Buffer>((cb) => s.readFile(p, cb));
      await log.write({ actor: by, action: 'file.read', target: id, detail: p });
      return { data, mtime: stat.mtime };
    }),

    /** With an mtime the file must be unchanged since it was opened; without one it must not exist yet. */
    write: (id: string, path: string, data: Buffer, mtime: number | undefined, by: string) => sftp(id, async (s) => {
      const p = cleanPath(path);
      if (mtime === undefined) {
        try { await call<void>((cb) => s.writeFile(p, data, { flag: 'wx' }, cb as never)); } catch (err) {
          if (await call<ssh2.Stats>((cb) => s.stat(p, cb)).then(() => true, () => false)) throw new AppError('conflict', 'Nama file sudah dipakai.');
          throw err;
        }
      } else {
        const now = await call<ssh2.Stats>((cb) => s.stat(p, cb));
        if (now.mtime !== mtime) throw new AppError('conflict', 'File berubah di server sejak dibuka. Muat ulang sebelum menyimpan.');
        await call<void>((cb) => s.writeFile(p, data, cb as never));
      }
      await log.write({ actor: by, action: 'file.write', target: id, detail: p });
      return { mtime: (await call<ssh2.Stats>((cb) => s.stat(p, cb))).mtime };
    }),

    mkdir: (id: string, path: string, by: string) => sftp(id, async (s) => {
      await call<void>((cb) => s.mkdir(cleanPath(path), cb as never));
      await log.write({ actor: by, action: 'file.mkdir', target: id, detail: path });
    }),
    rename: (id: string, from: string, to: string, by: string) => sftp(id, async (s) => {
      await call<void>((cb) => s.rename(cleanPath(from), cleanPath(to), cb as never));
      await log.write({ actor: by, action: 'file.rename', target: id, detail: `${from} → ${to}` });
    }),
    /** Never recursive: a folder must be empty. */
    unlink: (id: string, path: string, by: string) => sftp(id, async (s) => {
      const p = cleanPath(path);
      const stat = await call<ssh2.Stats>((cb) => s.lstat(p, cb));
      await call<void>((cb) => (stat.isDirectory() ? s.rmdir(p, cb as never) : s.unlink(p, cb as never)));
      await log.write({ actor: by, action: 'file.delete', target: id, detail: p });
    }),
  };
}
export type Machines = ReturnType<typeof createMachines>;
