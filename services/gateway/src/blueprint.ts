import { MODULE_STATUS, type Connection, type ConnectionStatus } from './connections.js';
import type { Db } from './db.js';
import type { ModuleStatus } from './modules.js';

/**
 * Blueprint (5.5): peta Workspace dari data yang sudah tercatat. Tidak ada titik atau garis yang ditulis tangan, dan
 * tiap garis membawa alasannya. Hal yang tidak tercatat (misalnya di server mana sebuah agent berjalan) tidak ditebak.
 */
export type NodeKind = 'workspace' | 'client' | 'automation' | 'module' | 'service' | 'machine' | 'agent' | 'project';
export type BlueprintNode = { id: string; kind: NodeKind; label: string; status: ConnectionStatus | null; detail: string | null; href: string };
export type BlueprintEdge = { from: string; to: string; reason: string };
export type BlueprintInput = {
  connections: Connection[];
  modules: { id: string; menu: string; provider: string; status: ModuleStatus; message: string | null; note: string; checked_at: Date | null }[];
  sessions: { worker: string; harness: string; state: string }[];
  clients: { name: string; scopes: string[] }[];
  telegram: { token: boolean; connected: boolean; error: string | null };
  work: { project: string | null; agent: string | null; n: number }[];
  deployments: { project: string; machine_id: string | null; domain: string | null; status: string }[];
  automations: { id: string; kind: 'schedule' | 'workflow'; name: string; project: string | null; agents: string[]; enabled: boolean }[];
  secrets: { project: string; n: number }[];
};
const MAX_PROJECTS = 40; const MAX_CLIENTS = 20;
/** Tempat token layanan, bukan project kerja. */
const TOKEN_PROJECT = 'integrasi';
const HUB = 'workspace';

export function buildBlueprint(d: BlueprintInput) {
  const nodes = new Map<string, BlueprintNode>(); const edges = new Map<string, BlueprintEdge>();
  const node = (n: BlueprintNode) => { if (!nodes.has(n.id)) nodes.set(n.id, n); };
  /** Garis hanya dibuat kalau kedua ujungnya ada. Alasan yang berbeda untuk pasangan yang sama digabung. */
  const edge = (from: string, to: string, reason: string) => {
    if (!nodes.has(from) || !nodes.has(to)) return;
    const key = `${from}>${to}`; const old = edges.get(key);
    if (!old) edges.set(key, { from, to, reason }); else if (!old.reason.split(', ').includes(reason)) old.reason += `, ${reason}`;
  };

  node({ id: HUB, kind: 'workspace', label: 'Workspace', status: 'connected', detail: 'Gateway yang menghubungkan semuanya', href: '/' });
  for (const m of d.modules) {
    node({ id: `module:${m.id}`, kind: 'module', label: m.provider, status: MODULE_STATUS[m.status], detail: m.message ?? m.note, href: `/${m.menu}` });
    edge(HUB, `module:${m.id}`, `Menu ${m.menu}`);
  }
  for (const c of d.connections) {
    const detail = [c.message, c.hint].filter(Boolean).join(' ') || null;
    if (c.group === 'harness') node({ id: c.id.replace('harness:', 'agent:'), kind: 'agent', label: c.name, status: c.status, detail, href: '/connections' });
    if (c.group === 'machine') { node({ id: c.id, kind: 'machine', label: c.name, status: c.status, detail, href: '/machines' }); edge(HUB, c.id, 'SSH'); }
    if (c.group === 'token') { const id = c.id.replace('token:', 'service:'); node({ id, kind: 'service', label: c.name.replace(/ \(.*\)$/, ''), status: c.status, detail, href: '/connections' }); edge(HUB, id, 'Token di Secrets'); }
  }
  const t = d.telegram;
  node({ id: 'service:telegram', kind: 'service', label: 'Telegram', status: t.connected ? (t.error ? 'degraded' : 'connected') : 'not_configured', detail: t.error ?? (t.connected ? 'Notifikasi HP' : 'Notifikasi HP belum disambungkan.'), href: '/notifications' });
  edge(HUB, 'service:telegram', 'Notifikasi');

  // Agent terlihat lewat bridge yang melapor. Modul Agent Worker memang hidup dari laporan yang sama.
  const bridge = d.modules.find((m) => m.menu === 'agent-worker');
  for (const s of d.sessions) if (bridge) edge(`module:${bridge.id}`, `agent:${s.harness}`, `Dilaporkan bridge ${s.worker}`);

  for (const c of d.clients.slice(0, MAX_CLIENTS)) {
    node({ id: `client:${c.name}`, kind: 'client', label: c.name, status: null, detail: `Token dengan ${c.scopes.length} izin`, href: '/access' });
    edge(`client:${c.name}`, HUB, 'Token akses');
  }

  const names = [...new Set([...d.deployments.map((x) => x.project), ...d.automations.map((x) => x.project), ...d.work.map((x) => x.project), ...d.secrets.map((x) => x.project)])].filter((p): p is string => !!p && p !== TOKEN_PROJECT);
  for (const p of names.slice(0, MAX_PROJECTS)) {
    const tasks = d.work.filter((w) => w.project === p).reduce((n, w) => n + w.n, 0); const secrets = d.secrets.find((s) => s.project === p)?.n ?? 0;
    const live = d.deployments.find((x) => x.project === p);
    node({ id: `project:${p}`, kind: 'project', label: p, status: null, detail: [`${tasks} task`, secrets && `${secrets} secret`, live?.domain].filter(Boolean).join(', '), href: live ? '/deploy' : secrets && !tasks ? '/secrets' : '/tasks' });
    if (secrets) edge(HUB, `project:${p}`, `${secrets} secret`);
  }
  for (const w of d.work) if (w.project) edge(w.agent ? `agent:${w.agent}` : HUB, `project:${w.project}`, `${w.n} task`);
  for (const x of d.deployments) if (x.machine_id && x.status === 'completed') edge(`machine:${x.machine_id}`, `project:${x.project}`, x.domain ? `Deploy ke ${x.domain}` : 'Deploy');
  for (const a of d.automations) {
    const id = `${a.kind}:${a.id}`;
    node({ id, kind: 'automation', label: a.name, status: a.enabled ? 'connected' : 'disabled', detail: a.kind === 'schedule' ? 'Jadwal' : 'Alur', href: a.kind === 'schedule' ? '/schedules' : `/workflows/${a.id}` });
    edge(id, HUB, a.kind === 'schedule' ? 'Jadwal' : 'Alur');
    for (const g of a.agents) edge(id, `agent:${g}`, 'Memakai agent ini');
    if (a.project) edge(id, `project:${a.project}`, 'Untuk project ini');
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], hidden: Math.max(0, names.length - MAX_PROJECTS) + Math.max(0, d.clients.length - MAX_CLIENTS) };
}

/** Bagian yang hanya ada di database. Nilai secret, isi task, dan token tidak pernah dibaca. */
export async function blueprintRows(db: Db): Promise<Pick<BlueprintInput, 'work' | 'deployments' | 'automations' | 'secrets' | 'clients'>> {
  const rows = async <T extends object>(sql: string) => (await db.query(sql)).rows as T[];
  const [work, deployments, schedules, workflows, secrets, clients] = await Promise.all([
    rows<BlueprintInput['work'][number]>(`select project, agent, count(*)::int n from tasks where project is not null group by project, agent order by max(updated_at) desc`),
    rows<BlueprintInput['deployments'][number]>(`select distinct on (d.project, d.machine_id) d.project, d.machine_id, d.domain, t.status from deployments d join tasks t on t.id = d.task_id order by d.project, d.machine_id, (t.status = 'completed') desc, d.created_at desc`),
    rows<{ id: string; name: string; project: string | null; agent: string | null; enabled: boolean }>('select id, name, project, agent, enabled from schedules order by name'),
    rows<{ id: string; name: string; project: string | null; steps: { agent?: string | null }[] }>('select id, name, project, steps from workflows order by name'),
    rows<BlueprintInput['secrets'][number]>('select project, count(*)::int n from secrets group by project order by project'),
    rows<BlueprintInput['clients'][number]>('select name, scopes from clients where revoked_at is null order by name'),
  ]);
  return {
    work, deployments, secrets, clients,
    automations: [
      ...schedules.map((s) => ({ id: s.id, kind: 'schedule' as const, name: s.name, project: s.project, agents: s.agent ? [s.agent] : [], enabled: s.enabled })),
      ...workflows.map((w) => ({ id: w.id, kind: 'workflow' as const, name: w.name, project: w.project, agents: [...new Set((w.steps ?? []).map((s) => s.agent).filter((a): a is string => !!a))], enabled: true })),
    ],
  };
}
