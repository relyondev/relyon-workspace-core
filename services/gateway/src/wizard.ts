import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import { AGENTS, type Agent, type Task, type Tasks } from './tasks.js';
import { validateSteps, type Step } from './workflow-graph.js';
import type { Workflows } from './workflows.js';

const MAX_PLAN = 10;
const FORMAT = `Tulis hasilnya sebagai satu blok kode json di akhir jawaban, persis bentuk ini:
\`\`\`json
{"steps":[{"id":"s1","title":"judul singkat","body":"perintah lengkap untuk agent","agent":"claude","parent":null},{"id":"s2","title":"...","body":"...","agent":"codex","parent":"s1"}]}
\`\`\``;
export const planPrompt = (request: string) => `Kamu perencana. Jangan mengerjakan permintaan ini dan jangan mengubah berkas apa pun. Pecah menjadi langkah yang masing-masing bisa dikerjakan satu agent sampai selesai.

Permintaan Mike:
${request}

Aturan:
- 1 sampai ${MAX_PLAN} langkah, sesedikit mungkin. Permintaan kecil cukup satu langkah.
- Tepat satu langkah pertama dengan parent null. Langkah lain menunjuk satu parent. Langkah dengan parent yang sama jalan bersamaan, jadi jangan sampai mengubah berkas yang sama.
- body harus berdiri sendiri. Agent hanya menerima body itu dan hasil langkah parent-nya.
- agent: claude untuk kode yang rumit dan tampilan, codex untuk kode backend, tes, dan review, antigravity untuk integrasi dan riset. Isi null kalau siapa saja bisa.
- Kalau permintaannya tidak jelas, tanyakan dulu ke Mike.

${FORMAT}`;

/** Blok json terakhir di jawaban agent, atau objek json polos kalau tidak ada blok. */
export function lastJson(text: string): unknown {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]!).reverse();
  for (const b of blocks.length ? blocks : [text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) { try { return JSON.parse(b); } catch { /* coba blok sebelumnya */ } }
  return undefined;
}

/** Membaca rencana dari jawaban agent. Bentuknya tidak dipercaya: semua diperiksa sebelum bisa dijalankan. */
export function parsePlan(result: string): { steps: Step[]; problem: null } | { steps: []; problem: string } {
  const bad = (problem: string) => ({ steps: [] as [], problem });
  const raw = lastJson(result);
  const list = (raw as { steps?: unknown } | undefined)?.steps;
  if (!Array.isArray(list) || !list.length) return bad('Agent tidak memberi rencana yang bisa dibaca. Minta dia menuliskannya ulang.');
  if (list.length > MAX_PLAN) return bad(`Rencananya ${list.length} langkah, maksimal ${MAX_PLAN}. Minta dipersingkat.`);
  const ids = new Map<string, string>();
  for (const [i, s] of list.entries()) if (typeof s?.id === 'string') ids.set(s.id, `s${i + 1}`);
  if (ids.size !== list.length) return bad('Ada langkah tanpa ID atau dengan ID kembar.');
  const steps: Step[] = [];
  for (const [i, s] of list.entries()) {
    if (typeof s.title !== 'string' || !s.title.trim() || typeof s.body !== 'string' || !s.body.trim()) return bad(`Langkah ${i + 1} tidak punya judul atau perintah.`);
    steps.push({ id: `s${i + 1}`, title: s.title.trim().slice(0, 80), body: s.body.trim().slice(0, 20000), agent: AGENTS.includes(s.agent) ? (s.agent as Agent) : null, parent: s.parent == null ? null : (ids.get(String(s.parent)) ?? 'tidak-ada') });
  }
  const problems = validateSteps(steps);
  return problems.length ? bad(problems.join(' ')) : { steps, problem: null };
}

type Row = { task_id: string; request: string; workflow_id: string | null; run_id: string | null; started_at: Date | null; created_at: Date };

export function createWizard(db: Db, tasks: Tasks, workflows: Workflows, log: ActivityLog) {
  function view(row: Row, task: Task) {
    const plan = task.status === 'completed' ? parsePlan(task.result ?? '') : { steps: [], problem: null };
    return { id: row.task_id, request: row.request, project: task.project, status: task.status, ...plan, workflow_id: row.workflow_id, run_id: row.run_id, started: row.started_at !== null, created_at: row.created_at };
  }
  async function get(id: string) {
    const row = (await db.query<Row>('select * from wizard_plans where task_id = $1', [id])).rows[0];
    if (!row) throw new AppError('not_found', 'Rencana tidak ditemukan.');
    return view(row, await tasks.get(id));
  }
  return {
    get,
    async list() {
      const rows = (await db.query<Row>('select * from wizard_plans order by created_at desc limit 30')).rows;
      return Promise.all(rows.map(async (r) => view(r, await tasks.get(r.task_id))));
    },
    async create(input: { text: string; project?: string; agent?: Agent }, by: string) {
      const line = input.text.split('\n')[0]!.trim();
      const { task } = await tasks.create({ title: `Rencana: ${line.length > 80 ? `${line.slice(0, 79)}…` : line}`, body: planPrompt(input.text), project: input.project, agent: input.agent }, by);
      await db.query('insert into wizard_plans (task_id, request) values ($1, $2)', [task.id, input.text]);
      return get(task.id);
    },
    /** Revisi memakai percakapan yang sama, jadi agent masih ingat rencananya. */
    async revise(id: string, text: string, by: string) {
      if ((await get(id)).started) throw new AppError('conflict', 'Rencana ini sudah dijalankan.');
      await tasks.followUp(id, `Ubah rencananya: ${text}\n\nTetap jangan mengerjakan permintaannya. ${FORMAT}`, by);
      return get(id);
    },
    async start(id: string, by: string) {
      const plan = await get(id);
      if (!plan.steps.length) throw new AppError('conflict', plan.problem ?? 'Rencananya belum selesai disusun.');
      // Penanda started_at adalah kuncinya: dua klik bersamaan tidak menjalankan rencana dua kali.
      const won = await db.query('update wizard_plans set started_at = now() where task_id = $1 and started_at is null', [id]);
      if (!won.rowCount) throw new AppError('conflict', 'Rencana ini sudah dijalankan.');
      try {
        const name = `${plan.request.split('\n')[0]!.trim().slice(0, 48)} ${id.slice(0, 8)}`;
        const flow = await workflows.create({ name, description: plan.request.slice(0, 500), project: plan.project, steps: plan.steps }, by);
        await db.query('update wizard_plans set workflow_id = $2 where task_id = $1', [id, flow.id]);
        const run = await workflows.start(flow.id, by);
        await db.query('update wizard_plans set run_id = $2 where task_id = $1', [id, run.id]);
      } catch (err) {
        await db.query('update wizard_plans set started_at = null where task_id = $1 and workflow_id is null', [id]);
        throw err;
      }
      await log.write({ actor: by, action: 'wizard.start', target: id, detail: plan.request });
      return get(id);
    },
  };
}
