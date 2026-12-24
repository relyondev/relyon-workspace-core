import type { Client, ClientChannel } from 'ssh2';
import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import type { Machines } from './machines.js';

const BUFFER = 256 * 1024;
const LEAVE_MS = 5 * 60_000;
type Size = { cols: number; rows: number };
type Event = { type: 'data' | 'replay'; data: string } | { type: 'end'; message: string };
type Live = { client: Client; channel: ClientChannel; chunks: Buffer[]; size: number; viewers: Set<(e: Event) => void>; timer?: NodeJS.Timeout };
type Row = { id: string; name: string; machine_id: string; container: string | null };

export const CONTAINER = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const sessionName = (id: string) => `ws-${id.slice(0, 8)}`;

/** tmux on the server keeps the session when the browser, network or gateway goes away. */
function command(t: Row): string {
  if (t.container && !CONTAINER.test(t.container)) throw new AppError('bad_request', 'Nama container tidak valid.');
  const inner = t.container ? `docker exec -it ${t.container} sh -c "if command -v bash >/dev/null; then exec bash; else exec sh; fi" || sleep 2` : '';
  return `if command -v tmux >/dev/null; then exec tmux -u new-session -A -s ${sessionName(t.id)} ${inner ? `'${inner}'` : ''} \\; set-option status off \\; set-option mouse on; else echo "tmux belum ada di server ini, jadi sesi hilang kalau koneksi putus."; ${inner || 'exec "$SHELL" -l'}; fi`;
}

export function createTerminals(db: Db, machines: Machines, log: ActivityLog) {
  const live = new Map<string, Live>();
  const opening = new Map<string, Promise<Live>>();

  async function row(id: string): Promise<Row> {
    const res = await db.query<Row>('select * from terminals where id = $1', [id]);
    if (!res.rows[0]) throw new AppError('not_found', 'Terminal tidak ditemukan.');
    return res.rows[0];
  }
  function stop(id: string, message: string) {
    const t = live.get(id);
    if (!t) return;
    live.delete(id);
    clearTimeout(t.timer);
    for (const send of t.viewers) send({ type: 'end', message });
    t.client.end();
  }

  async function start(id: string, size: Size, by: string): Promise<Live> {
    const t = await row(id);
    const { client, channel } = await machines.shell(t.machine_id, command(t), size);
    const entry: Live = { client, channel, chunks: [], size: 0, viewers: new Set() };
    channel.on('data', (data: Buffer) => {
      entry.chunks.push(data);
      entry.size += data.length;
      while (entry.size > BUFFER && entry.chunks.length > 1) entry.size -= entry.chunks.shift()!.length;
      for (const send of entry.viewers) send({ type: 'data', data: data.toString('base64') });
    });
    channel.on('close', () => { if (live.get(id) === entry) stop(id, 'Sesi selesai.'); });
    client.on('close', () => { if (live.get(id) === entry) stop(id, 'Koneksi SSH terputus.'); });
    live.set(id, entry);
    // Only the opening is logged. Keystrokes and output can hold secrets.
    await log.write({ actor: by, action: 'terminal.open', target: id, detail: t.name });
    return entry;
  }

  const LIST = `select t.id, t.name, t.machine_id, m.name as machine, t.container, t.created_at from terminals t join machines m on m.id = t.machine_id`;
  const shape = (r: { id: string }) => ({ ...r, live: live.has(r.id) });

  return {
    list: async () => (await db.query(`${LIST} order by t.created_at`)).rows.map(shape),

    async create(input: { name: string; machine_id: string; container?: string }, by: string) {
      if (!(await db.query('select 1 from machines where id = $1', [input.machine_id])).rowCount) throw new AppError('not_found', 'Machine tidak ditemukan.');
      const res = await db.query('insert into terminals (name, machine_id, container) values ($1, $2, $3) returning id', [input.name, input.machine_id, input.container ?? null]);
      await log.write({ actor: by, action: 'terminal.create', target: res.rows[0].id, detail: input.name });
      return shape((await db.query(`${LIST} where t.id = $1`, [res.rows[0].id])).rows[0]);
    },

    async remove(id: string, by: string): Promise<void> {
      const t = await row(id);
      // End the saved session on the server too, or it would keep running unseen.
      await machines.exec(t.machine_id, `tmux kill-session -t ${sessionName(id)} 2>/dev/null; true`).catch(() => undefined);
      stop(id, 'Terminal dihapus.');
      await db.query('delete from terminals where id = $1', [id]);
      await log.write({ actor: by, action: 'terminal.delete', target: id, detail: t.name });
    },

    async watch(id: string, size: Size, by: string, send: (e: Event) => void): Promise<() => void> {
      let entry = live.get(id);
      if (!entry) {
        let pending = opening.get(id);
        if (!pending) { pending = start(id, size, by).finally(() => opening.delete(id)); opening.set(id, pending); }
        entry = await pending;
      } else entry.channel.setWindow(size.rows, size.cols, 0, 0);
      const current = entry;
      clearTimeout(current.timer);
      if (current.size) send({ type: 'replay', data: Buffer.concat(current.chunks).toString('base64') });
      current.viewers.add(send);
      return () => {
        current.viewers.delete(send);
        if (current.viewers.size) return;
        current.timer = setTimeout(() => { if (live.get(id) === current) stop(id, 'Ditutup karena tidak dipakai.'); }, LEAVE_MS);
        current.timer.unref();
      };
    },
    input(id: string, data: string): void {
      const t = live.get(id);
      if (!t) throw new AppError('conflict', 'Terminal belum terbuka.');
      t.channel.write(data);
    },
    resize(id: string, size: Size): void { live.get(id)?.channel.setWindow(size.rows, size.cols, 0, 0); },
    closeAll: () => { for (const id of [...live.keys()]) stop(id, 'Gateway berhenti.'); },
  };
}
export type Terminals = ReturnType<typeof createTerminals>;
