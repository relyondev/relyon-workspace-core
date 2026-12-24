import type { Db } from './db.js';

export type Heartbeat = { id: string; harness: string; state: 'working' | 'blocked' | 'idle'; task_id?: string | null; last_output?: string };

/** Sessions are reported by whatever runs the agents. The herdr bridge will use the same call. */
export function createRuntime(db: Db) {
  return {
    async heartbeat(worker: string, h: Heartbeat): Promise<void> {
      await db.query(
        `insert into runtime_sessions (id, worker, harness, state, task_id, last_output, seen_at) values ($1, $2, $3, $4, $5, $6, now())
         on conflict (id) do update set harness = excluded.harness, state = excluded.state, task_id = excluded.task_id,
           last_output = excluded.last_output, seen_at = now()`,
        [`${worker}/${h.id}`, worker, h.harness, h.state, h.task_id ?? null, (h.last_output ?? '').slice(-2000)],
      );
    },
    async list() {
      const res = await db.query(
        `select s.id, s.worker, s.harness, case when s.seen_at < now() - interval '30 seconds' then 'offline' else s.state end as state,
           s.task_id, t.title as task_title, s.last_output, s.seen_at
         from runtime_sessions s left join tasks t on t.id = s.task_id
         where s.seen_at > now() - interval '7 days' order by s.id`,
      );
      return res.rows;
    },
  };
}
export type Runtime = ReturnType<typeof createRuntime>;
