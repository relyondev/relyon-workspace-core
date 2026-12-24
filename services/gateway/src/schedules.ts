import { Cron } from 'croner';
import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import type { Machines } from './machines.js';
import type { Agent, Tasks } from './tasks.js';

const LATE_MS = 5 * 60_000;
type Kind = 'agent' | 'backup' | 'server' | 'summary';
type Row = { id: string; name: string; kind: Kind; cron: string; timezone: string; title: string | null; body: string; project: string | null; agent: Agent | null; enabled: boolean; next_at: Date | null };
export type ScheduleInput = { name: string; cron: string; title: string; body?: string; project?: string; agent?: Agent };

export function nextRun(cron: string, timezone: string, from = new Date()): Date {
  let next: Date | null;
  try { next = new Cron(cron, { timezone, mode: '5-part' }).nextRun(from); } catch { throw new AppError('bad_request', 'Format jadwal tidak valid. Contoh: 0 7 * * 1-5'); }
  if (!next) throw new AppError('bad_request', 'Jadwal ini tidak pernah jatuh tempo.');
  return next;
}

/** Reads what the check command printed. Kept separate so the rules can be tested without a server. */
export function judgeServer(out: string): { ok: boolean; detail: string } {
  const v = Object.fromEntries(out.split('\n').map((l) => l.trim().split('=')).filter((p) => p.length === 2)) as Record<string, string>;
  const disk = Number(v.disk); const free = Number(v.free); const bad = v.bad?.split(',').filter(Boolean) ?? [];
  if (!v.disk || !v.free || Number.isNaN(disk) || Number.isNaN(free)) return { ok: false, detail: 'Server menjawab dengan data yang tidak lengkap.' };
  const problems = [disk >= 85 && `disk terpakai ${disk}%`, free < 700 && `RAM tersisa ${free} MB`, bad.length && `container bermasalah: ${bad.join(', ')}`].filter(Boolean);
  return { ok: !problems.length, detail: problems.length ? problems.join('; ') : `disk ${disk}%, RAM tersisa ${free} MB, container sehat` };
}
export function judgeBackup(out: string): { ok: boolean; detail: string } {
  const [age, bytes] = out.trim().split(' ').map(Number);
  if (!age && age !== 0) return { ok: false, detail: 'Belum ada file backup.' };
  if (age > 26) return { ok: false, detail: `Backup terakhir ${age} jam lalu.` };
  if (!bytes || bytes < 2000) return { ok: false, detail: 'File backup terakhir terlalu kecil.' };
  return { ok: true, detail: `Backup terakhir ${age} jam lalu, ${Math.round(bytes / 1024)} KB.` };
}
const SERVER = `echo disk=$(df --output=pcent / | tail -1 | tr -dc 0-9); echo free=$(free -m | awk '/^Mem/{print $7}'); echo bad=$(docker ps --filter health=unhealthy --format '{{.Names}}' | paste -sd,),$(docker ps --filter status=restarting --format '{{.Names}}' | paste -sd,)`;
const BACKUP = `f=$(ls -1t ~/backups/workspace-core/workspace-*.dump 2>/dev/null | head -1); [ -n "$f" ] && echo "$(( ($(date +%s) - $(stat -c %Y "$f")) / 3600 )) $(stat -c %s "$f")"`;

export function createSchedules(db: Db, tasks: Tasks, machines: Machines, log: ActivityLog) {
  const LIST = `select s.id, s.name, s.kind, s.cron, s.timezone, s.title, s.body, s.project, s.agent, s.enabled, s.next_at,
    (select json_build_object('status', case when r.task_id is null then r.status when t.status in ('completed') then 'ok' when t.status in ('failed','cancelled') then 'failed' else 'running' end, 'detail', r.detail, 'at', r.started_at, 'task_id', r.task_id)
     from schedule_runs r left join tasks t on t.id = r.task_id where r.schedule_id = s.id order by r.started_at desc limit 1) as last from schedules s`;

  async function row(id: string): Promise<Row> {
    const res = await db.query<Row>('select * from schedules where id = $1', [id]);
    if (!res.rows[0]) throw new AppError('not_found', 'Jadwal tidak ditemukan.');
    return res.rows[0];
  }
  async function perform(s: Row): Promise<{ ok: boolean; detail: string }> {
    if (s.kind === 'summary') {
      const c = (await db.query(`select count(*) filter (where status = 'completed')::int as done, count(*) filter (where status = 'failed')::int as failed,
        (select count(*)::int from tasks where status = 'blocked') as waiting, (select count(*)::int from tasks where status = 'queued') as queued from tasks where updated_at > now() - interval '1 day'`)).rows[0];
      const down = (await machines.list()).filter((m) => m.status !== 'online').map((m) => m.name);
      return { ok: true, detail: `24 jam terakhir: ${c.done} selesai, ${c.failed} gagal. Nunggu lo: ${c.waiting}. Antre: ${c.queued}.${down.length ? ` Server terputus: ${down.join(', ')}.` : ''}` };
    }
    const all = (await db.query<{ id: string; name: string }>('select id, name from machines order by created_at')).rows;
    if (!all.length) return { ok: false, detail: 'Belum ada Machine.' };
    // The workspace database lives on the first machine; health covers all of them.
    const parts = await Promise.all((s.kind === 'backup' ? all.slice(0, 1) : all).map(async (m) => {
      try { const r = s.kind === 'backup' ? judgeBackup(await machines.exec(m.id, BACKUP)) : judgeServer(await machines.exec(m.id, SERVER)); return { ok: r.ok, detail: `${m.name}: ${r.detail}` }; }
      catch (err) { return { ok: false, detail: `${m.name}: ${err instanceof AppError ? err.message : 'tidak bisa dicek'}` }; }
    }));
    return { ok: parts.every((p) => p.ok), detail: parts.map((p) => p.detail).join('\n') };
  }
  /** The unique (schedule, due time) row is the lock: only one caller can insert it. */
  async function start(s: Row, due: Date, trigger: 'jadwal' | 'susulan' | 'manual', by: string) {
    const made = await db.query<{ id: string }>('insert into schedule_runs (schedule_id, due_at, trigger) values ($1, $2, $3) on conflict do nothing returning id', [s.id, due, trigger]);
    const id = made.rows[0]?.id;
    if (!id) return;
    try {
      if (s.kind === 'agent') {
        const { task } = await tasks.create({ title: s.title!, body: s.body, project: s.project ?? undefined, agent: s.agent ?? undefined }, `jadwal: ${s.name}`, id);
        await db.query(`update schedule_runs set status = 'ok', task_id = $2, finished_at = now() where id = $1`, [id, task.id]);
        return;
      }
      const res = await perform(s);
      await db.query('update schedule_runs set status = $2, detail = $3, finished_at = now() where id = $1', [id, res.ok ? 'ok' : 'failed', res.detail]);
      if (!res.ok) await log.write({ actor: s.name, action: 'schedule.failed', target: s.id, detail: res.detail, outcome: 'error' });
      if (trigger === 'manual') await log.write({ actor: by, action: 'schedule.run', target: s.id, detail: s.name });
    } catch (err) {
      console.error(err);
      await db.query(`update schedule_runs set status = 'failed', detail = 'Gagal dijalankan.', finished_at = now() where id = $1`, [id]);
      await log.write({ actor: s.name, action: 'schedule.failed', target: s.id, detail: 'Gagal dijalankan.', outcome: 'error' });
    }
  }
  const one = async (id: string) => { await row(id); return (await db.query(`${LIST} where s.id = $1`, [id])).rows[0]; };

  return {
    list: async () => (await db.query(`${LIST} order by s.kind <> 'agent', s.name`)).rows,
    runs: async (id: string) => { await row(id); return (await db.query(`select r.id, r.due_at, r.trigger, case when r.task_id is null then r.status when t.status = 'completed' then 'ok' when t.status in ('failed','cancelled') then 'failed' else 'running' end as status, r.detail, r.task_id, r.started_at from schedule_runs r left join tasks t on t.id = r.task_id where r.schedule_id = $1 order by r.started_at desc limit 30`, [id])).rows; },
    async create(input: ScheduleInput, by: string) {
      const next = nextRun(input.cron, 'Asia/Jakarta');
      try {
        const res = await db.query<{ id: string }>(`insert into schedules (name, kind, cron, title, body, project, agent, next_at) values ($1, 'agent', $2, $3, $4, $5, $6, $7) returning id`, [input.name, input.cron, input.title, input.body ?? '', input.project ?? null, input.agent ?? null, next]);
        await log.write({ actor: by, action: 'schedule.create', target: res.rows[0]!.id, detail: input.name });
        return await one(res.rows[0]!.id);
      } catch (err) { if ((err as { code?: string }).code === '23505') throw new AppError('conflict', `Jadwal "${input.name}" sudah ada.`); throw err; }
    },
    async update(id: string, set: { enabled?: boolean; cron?: string }, by: string) {
      const s = await row(id);
      const cron = set.cron ?? s.cron; const enabled = set.enabled ?? s.enabled;
      // Resuming starts from now, so a long pause does not trigger a missed run.
      await db.query('update schedules set cron = $2, enabled = $3, next_at = $4 where id = $1', [id, cron, enabled, enabled ? nextRun(cron, s.timezone) : null]);
      await log.write({ actor: by, action: set.enabled === false ? 'schedule.pause' : 'schedule.update', target: id, detail: s.name });
      return one(id);
    },
    async remove(id: string, by: string) {
      const s = await row(id);
      if (s.kind !== 'agent') throw new AppError('conflict', 'Jadwal bawaan tidak bisa dihapus, tapi bisa dijeda.');
      await db.query('delete from schedules where id = $1', [id]);
      await log.write({ actor: by, action: 'schedule.delete', target: id, detail: s.name });
    },
    async runNow(id: string, by: string) { await start(await row(id), new Date(), 'manual', by); return one(id); },
    /** Runs what is due. After downtime each schedule runs once, not once per missed time. */
    async tick(now = new Date()) {
      await db.query(`update schedule_runs set status = 'failed', detail = 'Terputus karena gateway berhenti.', finished_at = now() where status = 'running' and started_at < now() - interval '10 minutes'`);
      for (const s of (await db.query<Row>('select * from schedules where enabled and next_at is null')).rows) await db.query('update schedules set next_at = $2 where id = $1', [s.id, nextRun(s.cron, s.timezone, now)]);
      const due = (await db.query<Row>('select * from schedules where enabled and next_at <= $1', [now])).rows;
      await Promise.all(due.map(async (s) => {
        const won = await db.query('update schedules set next_at = $3 where id = $1 and next_at = $2', [s.id, s.next_at, nextRun(s.cron, s.timezone, now)]);
        if (won.rowCount) await start(s, s.next_at!, now.getTime() - s.next_at!.getTime() > LATE_MS ? 'susulan' : 'jadwal', 'jadwal');
      }));
    },
  };
}
export type Schedules = ReturnType<typeof createSchedules>;
