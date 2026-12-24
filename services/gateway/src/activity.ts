import type { Db } from './db.js';

export type Entry = { actor: string; action: string; target?: string; detail?: string; outcome?: 'ok' | 'denied' | 'error' };

export function createActivity(db: Db) {
  return {
    async write(e: Entry): Promise<void> {
      await db.query('insert into activity (actor, action, target, detail, outcome) values ($1, $2, $3, $4, $5)', [
        e.actor, e.action, e.target ?? null, e.detail?.slice(0, 500) ?? null, e.outcome ?? 'ok',
      ]);
    },
    async list(opts: { limit: number; before?: number; target?: string }) {
      const res = await db.query(
        `select id::int, at, actor, action, target, detail, outcome from activity
         where ($2::bigint is null or id < $2) and ($3::text is null or target = $3) order by activity.id desc limit $1`,
        [opts.limit, opts.before ?? null, opts.target ?? null],
      );
      return res.rows;
    },
  };
}
export type ActivityLog = ReturnType<typeof createActivity>;
