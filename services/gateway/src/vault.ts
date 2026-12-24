import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Actor } from './auth.js';
import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';

export const KINDS = ['api_key', 'env', 'token', 'password', 'ssh_key'] as const;
export type Kind = (typeof KINDS)[number];
export type Item = { name: string; kind: Kind; value: string };
type Decision = 'once' | 'hour' | 'save' | 'deny';

const COLS = 'id, project, name, kind, note, version, updated_by, updated_at';
const EFFECTIVE = `case when status in ('pending','approved') and expires_at < now() then 'expired' else status end as status`;
const REQ = `id, client, action, project, names, reason, ${EFFECTIVE}, once, expires_at, created_at, decided_at`;

/** AES-256-GCM. The context binds a ciphertext to its row, so rows cannot be swapped in the database. */
function sealer(key: Buffer) {
  return {
    seal(text: string, context: string): Buffer {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    open(sealed: Buffer, context: string): string {
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12)).setAAD(Buffer.from(context)).setAuthTag(sealed.subarray(12, 28));
      return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

export function parseKey(text: string): Buffer {
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32) throw new Error('SECRETS_KEY harus 32 byte base64. Buat dengan: openssl rand -base64 32');
  return key;
}

export function createVault(db: Db, key: Buffer, log: ActivityLog) {
  const box = sealer(key);
  const ctx = (project: string, name: string) => `secret:${project}/${name}`;

  async function put(q: Pick<Db, 'query'>, project: string, item: Item, by: string, note?: string) {
    const res = await q.query(
      `insert into secrets (project, name, kind, sealed, note, updated_by) values ($1, $2, $3, $4, coalesce($5, ''), $6)
       on conflict (project, name) do update set kind = excluded.kind, sealed = excluded.sealed, note = coalesce($5, secrets.note),
         version = secrets.version + 1, updated_by = excluded.updated_by, updated_at = now() returning ${COLS}`,
      [project, item.name, item.kind, box.seal(item.value, ctx(project, item.name)), note ?? null, by],
    );
    return res.rows[0];
  }

  async function request(id: string, actor: Actor) {
    const res = await db.query(`select ${REQ} from secret_requests where id = $1 and ($2::uuid is null or client_id = $2)`, [id, actor.kind === 'client' ? actor.id : null]);
    if (!res.rows[0]) throw new AppError('not_found', 'Permintaan tidak ditemukan.');
    return res.rows[0];
  }

  return {
    /** Refuses to start with the wrong key instead of writing values nobody can open together. */
    async verifyKey(): Promise<void> {
      await db.query('insert into vault_check (sealed) values ($1) on conflict do nothing', [box.seal('ok', 'check')]);
      const res = await db.query('select sealed from vault_check');
      try { box.open(res.rows[0].sealed, 'check'); } catch { throw new Error('SECRETS_KEY tidak cocok dengan database ini.'); }
    },

    async list() { return (await db.query(`select ${COLS} from secrets order by project, name`)).rows; },

    async create(project: string, item: Item, note: string, by: string) {
      const old = await db.query('select 1 from secrets where project = $1 and name = $2', [project, item.name]);
      if (old.rowCount) throw new AppError('conflict', `${item.name} sudah ada di ${project}. Ubah nilainya dari daftar.`);
      const row = await put(db, project, item, by, note);
      await log.write({ actor: by, action: 'secret.create', target: row.id, detail: `${project}/${item.name}` });
      return row;
    },

    async update(id: string, value: string, by: string) {
      const old = await db.query('select project, name, kind from secrets where id = $1', [id]);
      if (!old.rows[0]) throw new AppError('not_found', 'Secret tidak ditemukan.');
      const { project, name, kind } = old.rows[0];
      const row = await put(db, project, { name, kind, value }, by);
      await log.write({ actor: by, action: 'secret.update', target: id, detail: `${project}/${name} versi ${row.version}` });
      return row;
    },

    async remove(id: string, by: string): Promise<void> {
      try {
        const res = await db.query('delete from secrets where id = $1 returning project, name', [id]);
        if (!res.rows[0]) throw new AppError('not_found', 'Secret tidak ditemukan.');
        await log.write({ actor: by, action: 'secret.delete', target: id, detail: `${res.rows[0].project}/${res.rows[0].name}` });
      } catch (err) {
        if ((err as { code?: string }).code === '23503' || (err as { code?: string }).code === '23001') throw new AppError('conflict', 'Masih dipakai Machine. Ganti kuncinya di sana dulu.');
        throw err;
      }
    },

    /** For the owner's eyes; logged. */
    async reveal(id: string, by: string): Promise<string> {
      const res = await db.query('select project, name, sealed from secrets where id = $1', [id]);
      const row = res.rows[0];
      if (!row) throw new AppError('not_found', 'Secret tidak ditemukan.');
      await log.write({ actor: by, action: 'secret.view', target: id, detail: `${row.project}/${row.name}` });
      return box.open(row.sealed, ctx(row.project, row.name));
    },

    /** For the gateway's own SSH connections. */
    async credential(id: string): Promise<{ kind: Kind; value: string }> {
      const res = await db.query('select project, name, kind, sealed from secrets where id = $1', [id]);
      const row = res.rows[0];
      return { kind: row.kind, value: box.open(row.sealed, ctx(row.project, row.name)) };
    },

    async ask(actor: Extract<Actor, { kind: 'client' }>, input: { action: 'read'; project: string; names?: string[]; reason: string } | { action: 'push'; project: string; items: Item[]; reason: string }) {
      const open = await db.query(`select count(*)::int n from secret_requests where client_id = $1 and status = 'pending' and expires_at > now()`, [actor.id]);
      if (open.rows[0].n >= 10) throw new AppError('rate_limited', 'Sudah ada 10 permintaan yang menunggu jawaban Mike.');
      let names: string[];
      let sealed: Buffer | null = null;
      const id = (await db.query('select gen_random_uuid() id')).rows[0].id as string;
      if (input.action === 'push') {
        names = input.items.map((i) => i.name);
        if (new Set(names).size !== names.length) throw new AppError('bad_request', 'Ada nama secret yang dobel.');
        sealed = box.seal(JSON.stringify(input.items), `request:${id}`);
      } else {
        // Fix the list now: a secret added later is never covered by an earlier approval.
        const found = await db.query(`select name from secrets where project = $1 and ($2::text[] is null or name = any($2)) order by name`, [input.project, input.names ?? null]);
        names = found.rows.map((r) => r.name);
        const missing = (input.names ?? []).filter((n) => !names.includes(n));
        if (missing.length || !names.length) throw new AppError('not_found', missing.length ? `Tidak ada di ${input.project}: ${missing.join(', ')}` : `Project ${input.project} belum punya secret.`);
      }
      await db.query('insert into secret_requests (id, client_id, client, action, project, names, reason, sealed) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, actor.id, actor.name, input.action, input.project, names, input.reason, sealed]);
      await log.write({ actor: actor.name, action: `secret.ask.${input.action}`, target: id, detail: `${input.project}: ${names.join(', ')}` });
      return request(id, actor);
    },

    request,

    async requests(actor: Actor) {
      const res = await db.query(`select ${REQ} from secret_requests where ($1::uuid is null or client_id = $1) order by (status = 'pending' and expires_at > now()) desc, created_at desc limit 50`, [actor.kind === 'client' ? actor.id : null]);
      return res.rows;
    },

    async decide(id: string, decision: Decision, owner: Actor) {
      const conn = await db.connect();
      try {
        await conn.query('begin');
        const res = await conn.query(`select *, expires_at < now() as expired from secret_requests where id = $1 for update`, [id]);
        const req = res.rows[0];
        if (!req) throw new AppError('not_found', 'Permintaan tidak ditemukan.');
        if (req.status !== 'pending' || req.expired) throw new AppError('conflict', 'Permintaan ini sudah dijawab atau kedaluwarsa.');
        const valid = decision === 'deny' || (req.action === 'push') === (decision === 'save');
        if (!valid) throw new AppError('bad_request', 'Jawaban tidak cocok dengan jenis permintaan.');
        if (decision === 'save') {
          for (const item of JSON.parse(box.open(req.sealed, `request:${id}`)) as Item[]) await put(conn, req.project, item, req.client);
        }
        const status = decision === 'deny' ? 'denied' : decision === 'save' ? 'saved' : 'approved';
        await conn.query(
          `update secret_requests set status = $2, once = $3, sealed = null, decided_at = now(),
             expires_at = case when $2 = 'approved' then now() + case when $3 then interval '15 minutes' else interval '1 hour' end else expires_at end where id = $1`,
          [id, status, decision === 'once' ? true : decision === 'hour' ? false : null],
        );
        await conn.query('commit');
        await log.write({ actor: owner.name, action: `secret.${decision}`, target: id, detail: `${req.client}, ${req.project}: ${req.names.join(', ')}` });
      } catch (err) {
        await conn.query('rollback');
        throw err;
      } finally {
        conn.release();
      }
      return request(id, owner);
    },

    async redeem(id: string, actor: Extract<Actor, { kind: 'client' }>): Promise<{ project: string; items: Item[] }> {
      const res = await db.query(
        `update secret_requests set status = case when once then 'used' else status end
         where id = $1 and client_id = $2 and action = 'read' and status = 'approved' and expires_at > now() returning project, names`,
        [id, actor.id],
      );
      if (!res.rows[0]) {
        const now = await request(id, actor);
        throw new AppError('conflict', `Belum bisa diambil. Status permintaan: ${now.status}.`);
      }
      const { project, names } = res.rows[0];
      const rows = await db.query('select name, kind, sealed from secrets where project = $1 and name = any($2) order by name', [project, names]);
      await log.write({ actor: actor.name, action: 'secret.read', target: id, detail: `${project}: ${names.join(', ')}` });
      return { project, items: rows.rows.map((r) => ({ name: r.name, kind: r.kind, value: box.open(r.sealed, ctx(project, r.name)) })) };
    },
  };
}
export type Vault = ReturnType<typeof createVault>;
