import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Db } from './db.js';
import { AppError } from './errors.js';

const Manifest = z.object({
  id: z.string().regex(/^[a-z-]+$/),
  menu: z.enum(['ide', 'memory', 'note', 'agent-os', 'agent-worker']),
  provider: z.string(),
  version: z.string().nullable(),
  capabilities: z.array(z.string()),
  /** Names of environment variables, never the URLs themselves. */
  healthUrlEnv: z.string().nullable(),
  openUrlEnv: z.string().nullable(),
  /** Online while an agent bridge keeps reporting. Used when the module has no HTTP address. */
  heartbeat: z.boolean().default(false),
  note: z.string(),
});
export type Manifest = z.infer<typeof Manifest>;
export type ModuleStatus = 'not_installed' | 'online' | 'degraded' | 'offline' | 'disabled';

export async function loadManifests(dir: string): Promise<Manifest[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  const list = await Promise.all(files.map(async (f) => Manifest.parse(JSON.parse(await readFile(join(dir, f), 'utf8')))));
  if (new Set(list.map((m) => m.menu)).size !== list.length) throw new Error('Satu menu hanya boleh punya satu manifest.');
  return list;
}

type Probe = { status: 'online' | 'degraded' | 'offline'; checked_at: Date; message: string | null };

export function createModules(db: Db, manifests: Manifest[], env: NodeJS.ProcessEnv = process.env) {
  const probes = new Map<string, Probe>();

  async function check(m: Manifest): Promise<void> {
    if (m.heartbeat) {
      const seen = (await db.query<{ at: Date | null; fresh: boolean | null }>(`select max(seen_at) as at, max(seen_at) > now() - interval '60 seconds' as fresh from runtime_sessions`)).rows[0];
      if (seen?.at) probes.set(m.id, { status: seen.fresh ? 'online' : 'offline', checked_at: new Date(), message: seen.fresh ? null : 'Bridge berhenti melapor' });
      return;
    }
    const url = m.healthUrlEnv ? env[m.healthUrlEnv] : undefined;
    if (!url) return;
    let probe: Probe;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
      await res.body?.cancel();
      probe = res.ok
        ? { status: 'online', checked_at: new Date(), message: null }
        : { status: 'degraded', checked_at: new Date(), message: `Health check menjawab HTTP ${res.status}` };
    } catch {
      probe = { status: 'offline', checked_at: new Date(), message: 'Tidak bisa dihubungi' };
    }
    probes.set(m.id, probe);
  }

  async function list() {
    const res = await db.query<{ id: string; enabled: boolean }>('select id, enabled from module_state');
    const state = new Map(res.rows.map((r) => [r.id, r.enabled]));
    return manifests.map((m) => {
      const installed = m.heartbeat ? probes.has(m.id) : Boolean(m.healthUrlEnv && env[m.healthUrlEnv]);
      const enabled = state.get(m.id) ?? true;
      const probe = probes.get(m.id);
      const status: ModuleStatus = !installed ? 'not_installed' : !enabled ? 'disabled' : (probe?.status ?? 'offline');
      return {
        id: m.id, menu: m.menu, provider: m.provider, version: m.version, capabilities: m.capabilities, note: m.note,
        enabled, status,
        message: status === 'not_installed' || status === 'disabled' ? null : (probe?.message ?? (probe ? null : 'Belum dicek')),
        checked_at: probe?.checked_at ?? null,
        open_url: installed && enabled && m.openUrlEnv ? (env[m.openUrlEnv] ?? null) : null,
      };
    });
  }

  return {
    list,
    checkAll: () => Promise.all(manifests.map(check)).then(() => undefined),
    /** Only the connection flag changes. Module data and volumes are never touched. */
    async setEnabled(id: string, enabled: boolean) {
      if (!manifests.some((m) => m.id === id)) throw new AppError('not_found', 'Modul tidak ditemukan.');
      await db.query('insert into module_state values ($1, $2) on conflict (id) do update set enabled = excluded.enabled', [id, enabled]);
      return (await list()).find((m) => m.id === id)!;
    },
  };
}
export type Modules = ReturnType<typeof createModules>;
