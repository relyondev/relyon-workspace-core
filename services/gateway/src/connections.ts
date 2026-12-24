import type { ModuleStatus } from './modules.js';
import { AGENTS, type Agent } from './tasks.js';

export type ConnectionStatus = 'connected' | 'unverified' | 'degraded' | 'disconnected' | 'not_configured' | 'disabled';
export type Connection = {
  id: string;
  group: 'token' | 'module' | 'harness' | 'machine';
  name: string;
  status: ConnectionStatus;
  message: string | null;
  checked_at: Date | null;
  /** Langkah berikutnya untuk Mike, kalau ada. */
  hint: string | null;
};

type SecretRow = { project: string; name: string; kind: string };
type ModuleRow = { id: string; menu: string; provider: string; status: ModuleStatus; message: string | null; checked_at: Date | null };
type SessionRow = { harness: string; state: 'working' | 'blocked' | 'idle' | 'offline'; last_output: string; seen_at: Date };
type MachineRow = { id: string; name: string; status: 'unchecked' | 'online' | 'offline' | 'untrusted'; message: string | null; checked_at: Date | null };
export type Inputs = { secrets: SecretRow[]; modules: ModuleRow[]; sessions: SessionRow[]; machines: MachineRow[] };

/** Token yang dibutuhkan konektor Fase 2. Nilainya tidak pernah dibaca di sini, hanya apakah barisnya ada. */
export const TOKEN_PROJECT = 'integrasi';
export const TOKENS = [
  { name: 'HOSTINGER_API_TOKEN', label: 'Hostinger API' },
  { name: 'GITHUB_TOKEN', label: 'GitHub' },
] as const;

const HARNESS: Record<Agent, { label: string; login: string }> = {
  claude: { label: 'Claude Code', login: 'claude auth login' },
  codex: { label: 'Codex', login: 'codex login --device-auth' },
  antigravity: { label: 'Antigravity', login: 'agy' },
};

/**
 * Bridge mengirim heartbeat `idle` untuk tiap harness dan mengisi last_output dengan kalimat ini kalau login belum ada.
 * Kalimatnya harus tetap sama dengan di services/bridge/bridge.mjs.
 */
export const NOT_LOGGED_IN = 'Belum login';

export const MODULE_STATUS: Record<ModuleStatus, ConnectionStatus> = {
  online: 'connected', degraded: 'degraded', offline: 'disconnected', disabled: 'disabled', not_installed: 'not_configured',
};
const MACHINE_STATUS = { online: 'connected', offline: 'disconnected', untrusted: 'degraded', unchecked: 'unverified' } as const;
const SAVE_TOKEN = `Simpan di menu Secrets, project ${TOKEN_PROJECT}, jenis Token.`;

function tokens({ secrets }: Inputs): Connection[] {
  return TOKENS.map(({ name, label }): Connection => {
    const base = { id: `token:${name}`, group: 'token' as const, name: `${label} (${name})`, checked_at: null };
    const found = secrets.find((s) => s.project === TOKEN_PROJECT && s.name === name);
    if (!found) return { ...base, status: 'not_configured', message: 'Belum ada di Secrets.', hint: SAVE_TOKEN };
    if (found.kind !== 'token') return { ...base, status: 'degraded', message: 'Jenisnya bukan Token.', hint: SAVE_TOKEN };
    // Tersimpan belum berarti bisa dipakai. Uji ke layanannya belum ada, jadi jangan dilaporkan "terhubung".
    return { ...base, status: 'unverified', message: 'Tersimpan, belum diuji ke layanannya.', hint: null };
  });
}

function memory({ modules }: Inputs): Connection[] {
  return modules.filter((m) => m.menu === 'memory').map((m): Connection => {
    const base = { id: `module:${m.id}`, group: 'module' as const, name: m.provider, checked_at: m.checked_at };
    if (m.status === 'not_installed') return { ...base, status: 'not_configured', message: null, hint: 'Isi MEMORY_HEALTH_URL di environment gateway.' };
    if (m.status !== 'disabled' && !m.checked_at) return { ...base, status: 'unverified', message: 'Belum dicek.', hint: null };
    return { ...base, status: MODULE_STATUS[m.status], message: m.message, hint: null };
  });
}

function harnesses({ sessions }: Inputs): Connection[] {
  return AGENTS.map((agent): Connection => {
    const { label, login } = HARNESS[agent];
    const base = { id: `harness:${agent}`, group: 'harness' as const, name: label };
    const seen = sessions.filter((s) => s.harness === agent).sort((a, b) => b.seen_at.getTime() - a.seen_at.getTime())[0];
    if (!seen) return { ...base, status: 'not_configured', message: 'Bridge belum pernah melapor.', checked_at: null, hint: 'Cek service workspace-bridge di server.' };
    const at = seen.seen_at;
    if (seen.state === 'offline') return { ...base, status: 'disconnected', message: 'Bridge berhenti melapor.', checked_at: at, hint: 'Cek service workspace-bridge di server.' };
    if (seen.state === 'idle' && seen.last_output.startsWith(NOT_LOGGED_IN)) {
      return { ...base, status: 'not_configured', message: 'Belum login.', checked_at: at, hint: `Di server: sudo -iu agent, lalu ${login}.` };
    }
    const message = seen.state === 'working' ? 'Sedang mengerjakan task.' : seen.state === 'blocked' ? 'Menunggu jawaban lo.' : null;
    return { ...base, status: 'connected', message, checked_at: at, hint: null };
  });
}

function machines({ machines: list }: Inputs): Connection[] {
  return list.map((m): Connection => ({
    id: `machine:${m.id}`, group: 'machine' as const, name: m.name, status: MACHINE_STATUS[m.status], checked_at: m.checked_at,
    message: m.status === 'unchecked' ? 'Belum dicek.' : m.message,
    hint: m.status === 'untrusted' ? 'Buka menu Machine dan konfirmasi fingerprint host.' : null,
  }));
}

/** Murni dari data yang sudah ada, tanpa akses jaringan. Dipanggil REST lewat satu route. */
export function judgeConnections(input: Inputs): Connection[] {
  return [...tokens(input), ...memory(input), ...harnesses(input), ...machines(input)];
}
