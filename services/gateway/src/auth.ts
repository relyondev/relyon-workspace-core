import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';
import { AppError } from './errors.js';

export const SCOPES = ['tasks:read', 'tasks:write', 'tasks:work', 'modules:read', 'activity:read', 'secrets:request', 'machines:read', 'library:read', 'memory:read', 'memory:write', 'note:read'] as const;
export type Scope = (typeof SCOPES)[number];

/** The owner may do everything; a client only what its scopes allow. */
export type Actor = { kind: 'owner'; name: 'mike' } | { kind: 'client'; name: string; id: string; scopes: Scope[] };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const SESSION_DAYS = 30;

export function allows(actor: Actor, scope: Scope): boolean {
  return actor.kind === 'owner' || actor.scopes.includes(scope);
}

export function createAuth(db: Db, ownerPassword: string) {
  const expected = createHash('sha256').update(ownerPassword).digest();
  let failures: number[] = [];

  return {
    async login(password: string): Promise<string> {
      const now = Date.now();
      failures = failures.filter((t) => now - t < 60_000);
      if (failures.length >= 5) throw new AppError('rate_limited', 'Terlalu banyak percobaan. Tunggu satu menit.');
      if (!timingSafeEqual(createHash('sha256').update(password).digest(), expected)) {
        failures.push(now);
        throw new AppError('unauthorized', 'Password salah.');
      }
      failures = [];
      const token = randomBytes(32).toString('base64url');
      await db.query('delete from owner_sessions where expires_at < now()');
      await db.query(`insert into owner_sessions values ($1, now() + interval '${SESSION_DAYS} days')`, [hash(token)]);
      return token;
    },

    async logout(token: string): Promise<void> {
      await db.query('delete from owner_sessions where token_hash = $1', [hash(token)]);
    },

    async fromSession(token: string): Promise<Actor | null> {
      const res = await db.query('select 1 from owner_sessions where token_hash = $1 and expires_at > now()', [hash(token)]);
      return res.rowCount ? { kind: 'owner', name: 'mike' } : null;
    },

    async fromToken(token: string): Promise<Actor | null> {
      const res = await db.query(
        'update clients set last_used_at = now() where token_hash = $1 and revoked_at is null returning id, name, scopes',
        [hash(token)],
      );
      const row = res.rows[0];
      return row ? { kind: 'client', id: row.id, name: row.name, scopes: row.scopes } : null;
    },

    async createClient(name: string, scopes: Scope[]) {
      const token = `ws_${randomBytes(32).toString('base64url')}`;
      try {
        const res = await db.query(
          'insert into clients (name, token_hash, scopes) values ($1, $2, $3) returning id, name, scopes, created_at, last_used_at',
          [name, hash(token), scopes],
        );
        return { client: res.rows[0], token };
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new AppError('conflict', `Client "${name}" sudah ada.`);
        throw err;
      }
    },

    async listClients() {
      const res = await db.query('select id, name, scopes, created_at, last_used_at from clients where revoked_at is null order by name');
      return res.rows;
    },

    async revokeClient(id: string): Promise<string> {
      const res = await db.query('update clients set revoked_at = now() where id = $1 and revoked_at is null returning name', [id]);
      if (!res.rows[0]) throw new AppError('not_found', 'Client tidak ditemukan.');
      return res.rows[0].name;
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
