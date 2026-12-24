import type { PoolClient } from 'pg';
import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import type { Status, Tasks } from './tasks.js';
import { descendantsOf, order, validateSteps, type Step } from './workflow-graph.js';

/** Hasil langkah sebelumnya ikut ke langkah berikutnya, dipotong supaya task tidak membengkak. */
const CONTEXT_MAX = 4000;
const DETAIL_MAX = 500;

export type Definition = { name: string; description: string; project: string | null; steps: Step[] };
type StepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled';
type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled';
const DONE: StepStatus[] = ['completed', 'failed', 'skipped', 'cancelled'];
const BAD: StepStatus[] = ['failed', 'skipped', 'cancelled'];

type WorkflowRow = Definition & { id: string; version: number; updated_at: Date };
type RunRow = { id: string; workflow_id: string; name: string; version: number; project: string | null; steps: Step[]; status: RunStatus; by: string; started_at: Date; finished_at: Date | null };
type RunStepRow = { run_id: string; step_id: string; status: StepStatus; task_id: string | null; detail: string; task_status: Status | null };

/** Urutan kunci dibuat tetap, karena jsonb di Postgres mengubah urutannya dan perbandingan teks akan salah. */
function normalize(d: Definition): Definition {
  return {
    name: d.name, description: d.description, project: d.project ?? null,
    steps: d.steps.map((s) => ({ id: s.id, title: s.title, body: s.body, agent: s.agent ?? null, parent: s.parent ?? null })),
  };
}
const same = (a: Definition, b: Definition) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function check(steps: Step[]) {
  const problems = validateSteps(steps);
  if (problems.length) throw new AppError('bad_request', problems.join(' '));
}

export function createWorkflows(db: Db, tasks: Tasks, log: ActivityLog) {
  const SELECT = `select w.id, w.name, w.description, w.project, w.steps, w.version, w.updated_at,
    (select json_build_object('id', r.id, 'status', r.status, 'started_at', r.started_at) from workflow_runs r where r.workflow_id = w.id order by r.started_at desc limit 1) as last_run
    from workflows w`;

  async function tx<T>(fn: (q: PoolClient) => Promise<T>): Promise<T> {
    const conn = await db.connect();
    try {
      await conn.query('begin');
      const out = await fn(conn);
      await conn.query('commit');
      return out;
    } catch (err) {
      await conn.query('rollback');
      throw err;
    } finally {
      conn.release();
    }
  }
  const taken = (err: unknown) => { if ((err as { code?: string }).code === '23505') throw new AppError('conflict', 'Nama alur ini sudah dipakai.'); throw err; };

  async function one(id: string) {
    const res = await db.query(`${SELECT} where w.id = $1`, [id]);
    if (!res.rows[0]) throw new AppError('not_found', 'Alur tidak ditemukan.');
    const w = res.rows[0] as WorkflowRow & { last_run: unknown };
    return { ...w, ...normalize(w), id: w.id };
  }

  /** Simpan definisi. Versi baru hanya dibuat kalau isinya benar-benar berubah. */
  async function save(id: string, input: Definition, note: string, by: string, action: string) {
    check(input.steps);
    const def = normalize(input);
    const changed = await tx(async (q) => {
      const cur = (await q.query<WorkflowRow>('select * from workflows where id = $1 for update', [id])).rows[0];
      if (!cur) throw new AppError('not_found', 'Alur tidak ditemukan.');
      if (same(cur, def)) return false;
      const version = cur.version + 1;
      await q.query('update workflows set name = $2, description = $3, project = $4, steps = $5, version = $6, updated_at = now() where id = $1', [id, def.name, def.description, def.project, JSON.stringify(def.steps), version]);
      await q.query('insert into workflow_versions (workflow_id, version, snapshot, note, by) values ($1, $2, $3, $4, $5)', [id, version, JSON.stringify(def), note, by]);
      return true;
    }).catch(taken);
    if (changed) await log.write({ actor: by, action, target: id, detail: def.name });
    return one(id);
  }

  // ---- mesin ----------------------------------------------------------------------------------------------

  const setStep = (runId: string, stepId: string, from: StepStatus, to: StepStatus, detail = '') =>
    db.query('update workflow_run_steps set status = $4, detail = $5 where run_id = $1 and step_id = $2 and status = $3', [runId, stepId, from, to, detail]);

  /**
   * Satu putaran untuk satu run: samakan langkah yang jalan dengan task-nya, mulai langkah yang induknya selesai,
   * lewati langkah di bawah yang gagal, lalu tutup run kalau semua langkah sudah selesai.
   * Aman dipanggil bersamaan: tiap perubahan memeriksa status lamanya, dan task dibuat dengan kunci tetap.
   */
  async function advance(runId: string) {
    const run = (await db.query<RunRow>('select * from workflow_runs where id = $1', [runId])).rows[0];
    if (!run || run.status !== 'running') return;
    const rows = (await db.query<{ step_id: string; status: StepStatus; task_id: string | null }>('select step_id, status, task_id from workflow_run_steps where run_id = $1', [runId])).rows;
    const state = new Map(rows.map((r) => [r.step_id, r]));
    const set = (id: string, status: StepStatus) => { state.get(id)!.status = status; };

    for (const r of rows.filter((x) => x.status === 'running')) {
      const task = r.task_id ? await tasks.get(r.task_id).catch(() => null) : null;
      if (!task) { await setStep(runId, r.step_id, 'running', 'failed', 'Task untuk langkah ini hilang.'); set(r.step_id, 'failed'); continue; }
      if (task.status === 'completed') { await setStep(runId, r.step_id, 'running', 'completed'); set(r.step_id, 'completed'); }
      else if (task.status === 'failed') { await setStep(runId, r.step_id, 'running', 'failed', clip(task.error ?? 'Task gagal.', DETAIL_MAX)); set(r.step_id, 'failed'); }
      else if (task.status === 'cancelled') { await setStep(runId, r.step_id, 'running', 'cancelled', 'Task dibatalkan.'); set(r.step_id, 'cancelled'); }
    }

    for (const step of order(run.steps)) {
      const cur = state.get(step.id);
      if (!cur || cur.status !== 'pending') continue;
      const parent = step.parent ? state.get(step.parent) : null;
      if (parent && BAD.includes(parent.status)) { await setStep(runId, step.id, 'pending', 'skipped', 'Dilewati karena langkah sebelumnya tidak selesai.'); set(step.id, 'skipped'); continue; }
      if (parent && parent.status !== 'completed') continue;
      let context = '';
      if (parent?.task_id) {
        const before = await tasks.get(parent.task_id).catch(() => null);
        const title = run.steps.find((s) => s.id === step.parent)?.title ?? '';
        if (before?.result) context = `\n\nHasil langkah sebelumnya (${title}):\n${clip(before.result, CONTEXT_MAX)}`;
      }
      const { task } = await tasks.create(
        { title: clip(`${run.name}: ${step.title}`, 200), body: `${step.body}${context}`, project: run.project ?? undefined, agent: step.agent ?? undefined },
        `alur: ${run.name}`, `${run.id}:${step.id}`,
      );
      await db.query(`update workflow_run_steps set status = 'running', task_id = $3 where run_id = $1 and step_id = $2 and status = 'pending'`, [runId, step.id, task.id]);
      set(step.id, 'running');
    }

    if ([...state.values()].every((s) => DONE.includes(s.status))) {
      const failed = [...state.values()].some((s) => s.status === 'failed' || s.status === 'cancelled');
      const closed = await db.query(`update workflow_runs set status = $2, finished_at = now() where id = $1 and status = 'running'`, [runId, failed ? 'failed' : 'completed']);
      if (closed.rowCount && failed) await log.write({ actor: `alur: ${run.name}`, action: 'workflow.failed', target: run.workflow_id, detail: 'Ada langkah yang gagal.', outcome: 'error' });
    }
  }

  async function runRow(id: string): Promise<RunRow> {
    const res = await db.query<RunRow>('select * from workflow_runs where id = $1', [id]);
    if (!res.rows[0]) throw new AppError('not_found', 'Run tidak ditemukan.');
    return res.rows[0];
  }

  async function present(runs: RunRow[]) {
    if (!runs.length) return [];
    const rows = (await db.query<RunStepRow>(
      `select s.run_id, s.step_id, s.status, s.task_id, s.detail, t.status as task_status from workflow_run_steps s left join tasks t on t.id = s.task_id where s.run_id = any($1)`,
      [runs.map((r) => r.id)],
    )).rows;
    return runs.map((r) => ({
      id: r.id, workflow_id: r.workflow_id, name: r.name, version: r.version, status: r.status, by: r.by, started_at: r.started_at, finished_at: r.finished_at,
      steps: order(r.steps).map((s) => {
        const x = rows.find((row) => row.run_id === r.id && row.step_id === s.id);
        return { step_id: s.id, title: s.title, status: x?.status ?? 'pending', task_id: x?.task_id ?? null, task_status: x?.task_status ?? null, detail: x?.detail ?? '' };
      }),
    }));
  }
  const detail = async (id: string) => (await present([await runRow(id)]))[0]!;

  return {
    list: async () => (await db.query(`${SELECT} order by w.name`)).rows.map((w: WorkflowRow & { last_run: unknown }) => ({ ...w, ...normalize(w), id: w.id })),
    get: one,

    async create(input: Definition, by: string) {
      check(input.steps);
      const def = normalize(input);
      const id = await tx(async (q) => {
        const made = await q.query<{ id: string }>('insert into workflows (name, description, project, steps) values ($1, $2, $3, $4) returning id', [def.name, def.description, def.project, JSON.stringify(def.steps)]);
        await q.query(`insert into workflow_versions (workflow_id, version, snapshot, note, by) values ($1, 1, $2, 'versi pertama', $3)`, [made.rows[0]!.id, JSON.stringify(def), by]);
        return made.rows[0]!.id;
      }).catch(taken);
      await log.write({ actor: by, action: 'workflow.create', target: id, detail: def.name });
      return one(id);
    },

    update: (id: string, input: Definition, note: string, by: string) => save(id, input, note, by, 'workflow.update'),

    async versions(id: string) {
      await one(id);
      return (await db.query(`select version, note, by, created_at, jsonb_array_length(snapshot->'steps')::int as step_count from workflow_versions where workflow_id = $1 order by version desc`, [id])).rows;
    },

    /** Memulihkan dicatat sebagai versi baru, jadi riwayat tidak pernah hilang. */
    async restore(id: string, version: number, by: string) {
      await one(id);
      const old = (await db.query<{ snapshot: Definition }>('select snapshot from workflow_versions where workflow_id = $1 and version = $2', [id, version])).rows[0];
      if (!old) throw new AppError('not_found', 'Versi tidak ditemukan.');
      return save(id, old.snapshot, `pulihkan dari v${version}`, by, 'workflow.restore');
    },

    async remove(id: string, by: string) {
      const w = await one(id);
      const active = await db.query(`select 1 from workflow_runs where workflow_id = $1 and status = 'running' limit 1`, [id]);
      if (active.rowCount) throw new AppError('conflict', 'Alur ini masih punya run yang berjalan. Batalkan dulu.');
      await db.query('delete from workflows where id = $1', [id]);
      await log.write({ actor: by, action: 'workflow.delete', target: id, detail: w.name });
    },

    async start(id: string, by: string) {
      const w = await one(id);
      const run = (await db.query<{ id: string }>('insert into workflow_runs (workflow_id, name, version, project, steps, by) values ($1, $2, $3, $4, $5, $6) returning id', [id, w.name, w.version, w.project, JSON.stringify(w.steps), by])).rows[0]!;
      await db.query('insert into workflow_run_steps (run_id, step_id) select $1::uuid, s->>\'id\' from jsonb_array_elements($2::jsonb) s', [run.id, JSON.stringify(w.steps)]);
      await log.write({ actor: by, action: 'workflow.run', target: run.id, detail: w.name });
      await advance(run.id);
      return detail(run.id);
    },

    runs: async (id: string) => { await one(id); return present((await db.query<RunRow>('select * from workflow_runs where workflow_id = $1 order by started_at desc limit 20', [id])).rows); },
    run: detail,

    async cancel(runId: string, by: string) {
      const run = await runRow(runId);
      const won = await db.query(`update workflow_runs set status = 'cancelled', finished_at = now() where id = $1 and status = 'running'`, [runId]);
      if (!won.rowCount) throw new AppError('conflict', `Run berstatus ${run.status}, jadi tidak bisa dibatalkan.`);
      await db.query(`update workflow_run_steps set status = 'cancelled', detail = 'Run dibatalkan.' where run_id = $1 and status = 'pending'`, [runId]);
      const live = (await db.query<{ step_id: string; task_id: string | null }>(`select step_id, task_id from workflow_run_steps where run_id = $1 and status = 'running'`, [runId])).rows;
      for (const s of live) {
        if (s.task_id) await tasks.cancel(s.task_id, by).catch(() => undefined);
        const task = s.task_id ? await tasks.get(s.task_id).catch(() => null) : null;
        const to: StepStatus = task?.status === 'completed' ? 'completed' : task?.status === 'failed' ? 'failed' : 'cancelled';
        await setStep(runId, s.step_id, 'running', to, to === 'cancelled' ? 'Run dibatalkan.' : '');
      }
      await log.write({ actor: by, action: 'workflow.cancel', target: runId, detail: run.name });
      return detail(runId);
    },

    /** Mengulang langkah yang gagal: task-nya diantrekan lagi, langkah di bawahnya menunggu lagi. */
    async retry(runId: string, stepId: string, by: string) {
      const run = await runRow(runId);
      if (run.status === 'cancelled') throw new AppError('conflict', 'Run ini dibatalkan, jadi tidak bisa dilanjutkan.');
      const step = (await db.query<{ status: StepStatus; task_id: string | null }>('select status, task_id from workflow_run_steps where run_id = $1 and step_id = $2', [runId, stepId])).rows[0];
      if (!step) throw new AppError('not_found', 'Langkah tidak ditemukan.');
      if ((step.status !== 'failed' && step.status !== 'cancelled') || !step.task_id) throw new AppError('conflict', 'Hanya langkah yang gagal yang bisa diulang.');
      await tasks.retry(step.task_id, by);
      await db.query(`update workflow_run_steps set status = 'running', detail = '' where run_id = $1 and step_id = $2 and status in ('failed','cancelled')`, [runId, stepId]);
      await db.query(`update workflow_run_steps set status = 'pending', detail = '' where run_id = $1 and step_id = any($2) and status = 'skipped'`, [runId, descendantsOf(run.steps, stepId)]);
      await db.query(`update workflow_runs set status = 'running', finished_at = null where id = $1 and status = 'failed'`, [runId]);
      await log.write({ actor: by, action: 'workflow.retry', target: runId, detail: run.steps.find((s) => s.id === stepId)?.title ?? stepId });
      return detail(runId);
    },

    advance,
    /** Dipanggil berkala oleh gateway. Satu run yang rusak tidak boleh menghentikan yang lain. */
    async tick() {
      for (const r of (await db.query<{ id: string }>(`select id from workflow_runs where status = 'running'`)).rows) {
        await advance(r.id).catch((err) => console.error('alur', r.id, err));
      }
    },
  };
}
export type Workflows = ReturnType<typeof createWorkflows>;
