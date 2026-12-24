import { parse } from 'yaml';
import type { ActivityLog } from './activity.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import type { Tasks } from './tasks.js';

export type DeployInput = {
  machine_id: string; project: string; public: boolean; domain?: string; push_repo?: string; auto_deploy: boolean;
} & ({ source: 'github'; repo: string; branch?: string } | { source: 'compose'; compose: string });

/** Things in a Compose file that reach beyond the project itself. */
export function reviewCompose(text: string): { services: string[]; risks: string[] } {
  let doc: unknown;
  try { doc = parse(text, { maxAliasCount: 50 }); } catch { throw new AppError('bad_request', 'YAML tidak bisa dibaca. Cek indentasinya.'); }
  const services = (doc as { services?: Record<string, Record<string, unknown>> } | null)?.services;
  if (!services || typeof services !== 'object' || Array.isArray(services) || !Object.keys(services).length) throw new AppError('bad_request', 'Compose harus punya minimal satu service.');
  const risks: string[] = [];
  for (const [name, s] of Object.entries(services)) {
    if (!s || typeof s !== 'object' || !(s.image || s.build || s.extends)) throw new AppError('bad_request', `Service ${name} belum punya image atau build.`);
    if (s.privileged === true) risks.push(`${name} berjalan privileged`);
    if (s.network_mode === 'host') risks.push(`${name} memakai network host`);
    for (const v of Array.isArray(s.volumes) ? s.volumes : []) {
      const from = typeof v === 'string' ? v.split(':')[0] : (v as { source?: string })?.source;
      if (from?.includes('docker.sock')) risks.push(`${name} mendapat akses Docker penuh`);
      else if (from?.startsWith('/')) risks.push(`${name} memakai folder server ${from}`);
    }
    for (const p of Array.isArray(s.ports) ? s.ports : []) {
      const o = p as { published?: unknown; host_ip?: string };
      const text = typeof p === 'object' ? `${o.host_ip ? `${o.host_ip}:` : ''}${o.published ?? ''}` : String(p);
      if (!/^(127\.|localhost)/.test(text)) risks.push(`${name} membuka port ${typeof p === 'object' ? o.published : p} ke semua jaringan`);
    }
  }
  return { services: Object.keys(services), risks };
}

function brief(d: DeployInput, machine: string, risks: string[]): string {
  const lines = [
    'Ikuti runbook deploy/RUNBOOK.md di Agent Workspace. Jawaban form ini sudah disetujui Mike.', '',
    `Server: ${machine}`, `Project: ${d.project}`,
    d.source === 'github' ? `Sumber: ${d.repo}, branch ${d.branch ?? 'default'}` : 'Sumber: Compose manual, isinya di bawah',
    `Akses publik: ${d.public ? 'ya' : 'tidak, hanya jaringan internal'}`,
    `Domain: ${d.domain ?? 'tidak pakai'}`,
    `Push ke GitHub: ${d.push_repo ? `ya, repo ${d.push_repo} (private kalau baru)` : 'tidak'}`,
    `Auto deploy saat ada push: ${d.auto_deploy ? 'ya' : 'tidak'}`,
  ];
  if (risks.length) lines.push('', 'Catatan dari pemeriksaan Compose:', ...risks.map((r) => `- ${r}`));
  if (d.source === 'compose') lines.push('', 'compose.yaml:', '```yaml', d.compose.trimEnd(), '```');
  return lines.join('\n');
}

export function createDeployments(db: Db, tasks: Tasks, log: ActivityLog) {
  const LIST = `select d.id, d.project, d.machine, d.source, d.repo, d.branch, d.public, d.domain, d.push_repo, d.auto_deploy, d.task_id, t.status, t.question, t.result, t.error, d.created_at from deployments d join tasks t on t.id = d.task_id`;
  return {
    list: async () => (await db.query(`${LIST} order by d.created_at desc limit 100`)).rows,
    async create(d: DeployInput, by: string) {
      if (d.domain && !d.public) throw new AppError('bad_request', 'Domain hanya untuk project dengan akses publik.');
      if (d.auto_deploy && d.source === 'compose' && !d.push_repo) throw new AppError('bad_request', 'Auto deploy butuh repo GitHub.');
      const m = await db.query('select name from machines where id = $1', [d.machine_id]);
      if (!m.rows[0]) throw new AppError('not_found', 'Machine tidak ditemukan.');
      const busy = await db.query(`select 1 from deployments d join tasks t on t.id = d.task_id where d.machine_id = $1 and d.project = $2 and t.status in ('queued','running','blocked')`, [d.machine_id, d.project]);
      if (busy.rowCount) throw new AppError('conflict', `Deploy ${d.project} di ${m.rows[0].name} masih berjalan.`);
      const risks = d.source === 'compose' ? reviewCompose(d.compose).risks : [];
      const { task } = await tasks.create({ title: `Deploy ${d.project} ke ${m.rows[0].name}`, body: brief(d, m.rows[0].name, risks), project: d.project }, by);
      const res = await db.query(
        `insert into deployments (project, machine_id, machine, source, repo, branch, compose, public, domain, push_repo, auto_deploy, task_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [d.project, d.machine_id, m.rows[0].name, d.source, d.source === 'github' ? d.repo : null, d.source === 'github' ? (d.branch ?? null) : null, d.source === 'compose' ? d.compose : null, d.public, d.domain ?? null, d.push_repo ?? null, d.auto_deploy, task.id],
      );
      await log.write({ actor: by, action: 'deploy.create', target: res.rows[0].id, detail: `${d.project} ke ${m.rows[0].name}` });
      return (await db.query(`${LIST} where d.id = $1`, [res.rows[0].id])).rows[0];
    },
  };
}
