import type { Db } from './db.js';
import { AppError } from './errors.js';
import type { ActivityLog } from './activity.js';

export const STATUSES = ['queued', 'running', 'blocked', 'completed', 'failed', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];
export const AGENTS = ['claude', 'codex', 'antigravity'] as const;
export type Agent = (typeof AGENTS)[number];

export type Task = {
  id: string; title: string; body: string; project: string | null; agent: Agent | null; status: Status;
  question: string | null; answer: string | null; result: string | null; error: string | null;
  source: string; worker: string | null; review: boolean; created_at: Date; updated_at: Date;
};

const COLS = 'id, title, body, project, agent, status, question, answer, result, error, source, worker, review, created_at, updated_at';

export type MessageKind = 'prompt' | 'question' | 'answer' | 'result' | 'error';
export type Message = { id: number; role: 'user' | 'agent'; kind: MessageKind; author: string; body: string; at: Date };

export type Report =
  | { status: 'blocked'; question: string }
  | { status: 'completed'; result: string }
  | { status: 'failed'; error: string };

/** All task state changes live here; REST and MCP both call these functions. */
export function createTasks(db: Db, log: ActivityLog) {
  async function get(id: string): Promise<Task> {
    const res = await db.query<Task>(`select ${COLS} from tasks where id = $1`, [id]);
    if (!res.rows[0]) throw new AppError('not_found', 'Task tidak ditemukan.');
    return res.rows[0];
  }

  // The status check is part of the update, so two callers cannot both win. A message is written by the
  // same statement, so the conversation never disagrees with the status.
  async function move(id: string, from: Status[], set: string, values: unknown[], actor: string, action: string, detail?: string, extra = 'true', message?: { role: 'user' | 'agent'; kind: MessageKind; body: string }) {
    const params = [id, from, ...values];
    const say = message ? `, m as (insert into task_messages (task_id, role, kind, author, body) select id, $${params.length + 1}, $${params.length + 2}, $${params.length + 3}, $${params.length + 4} from t)` : '';
    const res = await db.query<Task>(
      `with t as (update tasks set ${set}, updated_at = now() where id = $1 and status = any($2) and ${extra} returning ${COLS})${say} select * from t`,
      message ? [...params, message.role, message.kind, actor, message.body] : params,
    );
    const task = res.rows[0];
    if (!task) {
      const current = await get(id);
      throw new AppError('conflict', `Task berstatus ${current.status}, jadi aksi ini tidak bisa dijalankan.`);
    }
    await log.write({ actor, action, target: id, detail: detail ?? task.title });
    return task;
  }

  return {
    get,

    async list(status?: Status, limit = 100): Promise<Task[]> {
      const res = await db.query<Task>(
        `select ${COLS} from tasks where $1::text is null or status = $1 order by updated_at desc limit $2`,
        [status ?? null, limit],
      );
      return res.rows;
    },

    async create(input: { title: string; body?: string; project?: string; agent?: Agent; review?: boolean; group_id?: string }, actor: string, key?: string): Promise<{ task: Task; created: boolean }> {
      const res = await db.query<Task>(
        `with t as (insert into tasks (title, body, project, source, idempotency_key, agent, review, group_id) values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (source, idempotency_key) do nothing returning ${COLS}),
         m as (insert into task_messages (task_id, role, kind, author, body) select id, 'user', 'prompt', source, case when body = '' then title else title || E'\\n\\n' || body end from t)
         select * from t`,
        [input.title, input.body ?? '', input.project ?? null, actor, key ?? null, input.agent ?? null, input.review ?? false, input.group_id ?? null],
      );
      if (res.rows[0]) {
        await log.write({ actor, action: 'task.create', target: res.rows[0].id, detail: input.title });
        return { task: res.rows[0], created: true };
      }
      const old = await db.query<Task>(`select ${COLS} from tasks where source = $1 and idempotency_key = $2`, [actor, key]);
      return { task: old.rows[0]!, created: false };
    },

    cancel: (id: string, actor: string) => move(id, ['queued', 'running', 'blocked'], `status = 'cancelled', question = null`, [], actor, 'task.cancel'),

    retry: (id: string, actor: string) =>
      move(id, ['failed', 'cancelled'], `status = 'queued', error = null, question = null, answer = null, worker = null`, [], actor, 'task.retry'),

    /** Answering returns the task to the queue for the same worker to pick up. */
    respond: (id: string, answer: string, actor: string) =>
      move(id, ['blocked'], `status = 'queued', answer = $3`, [answer], actor, 'task.respond', answer, 'true', { role: 'user', kind: 'answer', body: answer }),

    /** Continue a finished task in the same agent conversation. */
    followUp: (id: string, text: string, actor: string) =>
      move(id, ['completed', 'failed'], `status = 'queued', answer = $3, question = null, result = null, error = null`, [text], actor, 'task.followup', text, 'worker is not null', { role: 'user', kind: 'prompt', body: text }),

    /** `agents` limits the claim to harnesses that are logged in; `resumeOnly` takes only answered tasks. */
    async claim(worker: string, agents?: Agent[], resumeOnly = false): Promise<Task | null> {
      const res = await db.query<Task>(
        `update tasks set status = 'running', worker = $1, updated_at = now() where id = (
           select id from tasks where status = 'queued' and (worker = $1 or (worker is null and not $3))
             and ($2::text[] is null or agent is null or agent = any($2))
           order by (worker is not null) desc, created_at limit 1 for update skip locked
         ) returning ${COLS}`,
        [worker, agents ?? null, resumeOnly],
      );
      const task = res.rows[0] ?? null;
      if (task) await log.write({ actor: worker, action: 'task.start', target: task.id, detail: task.title });
      return task;
    },

    report(id: string, worker: string, report: Report): Promise<Task> {
      const value = report.status === 'blocked' ? report.question : report.status === 'completed' ? report.result : report.error;
      const column = report.status === 'blocked' ? 'question' : report.status === 'completed' ? 'result' : 'error';
      const clear = report.status === 'blocked' ? '' : ', question = null';
      return move(id, ['running'], `status = $3, ${column} = $4${clear}`, [report.status, value, worker], worker, `task.${report.status}`, value, 'worker = $5', { role: 'agent', kind: column, body: value });
    },

    async messages(id: string): Promise<Message[]> {
      await get(id);
      return (await db.query<Message>('select id::int, role, kind, author, body, at from task_messages where task_id = $1 order by task_messages.id', [id])).rows;
    },

    /** Percakapan terbaru dulu, dengan cuplikan pesan terakhirnya. */
    async chats(agent?: Agent, limit = 60) {
      return (await db.query(
        `select t.id, t.title, t.agent, t.project, t.status, t.group_id, t.worker is not null as can_continue, l.role as last_role, left(l.body, 200) as last_text, l.at as last_at,
           (select count(*)::int from task_messages c where c.task_id = t.id) as messages
         from tasks t join lateral (select role, body, at from task_messages where task_id = t.id order by id desc limit 1) l on true
         where $1::text is null or t.agent = $1 order by l.at desc, t.id limit $2`, [agent ?? null, limit])).rows;
    },

    async counts(): Promise<Record<Status, number>> {
      const res = await db.query<{ status: Status; n: number }>('select status, count(*)::int n from tasks group by status');
      const out = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
      for (const row of res.rows) out[row.status] = row.n;
      return out;
    },
  };
}
export type Tasks = ReturnType<typeof createTasks>;
