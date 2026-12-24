'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { components } from './contract';

type Schemas = components['schemas'];
export type Task = Schemas['Task'];
export type TaskStatus = Schemas['TaskStatus'];
export type Module = Schemas['Module'];
export type Connection = Schemas['Connection'];
export type Session = Schemas['Session'];
export type Activity = Schemas['Activity'];
export type Client = Schemas['Client'];
export type Scope = Schemas['Scope'];
export type Overview = Schemas['Overview'];
export type Secret = Schemas['Secret'];
export type SecretKind = Schemas['SecretKind'];
export type SecretRequest = Schemas['SecretRequest'];
export type Machine = Schemas['Machine'];
export type Terminal = Schemas['Terminal'];
export type Container = Schemas['Container'];
export type Deployment = Schemas['Deployment'];
export type ComposeReview = Schemas['ComposeReview'];
export type Schedule = Schemas['Schedule'];
export type ScheduleRun = Schemas['ScheduleRun'];
export type Workflow = Schemas['Workflow'];
export type WorkflowStep = Schemas['WorkflowStep'];
export type WorkflowVersion = Schemas['WorkflowVersion'];
export type WorkflowRun = Schemas['WorkflowRun'];
export type WorkflowRunStep = Schemas['WorkflowRunStep'];
export type Review = Schemas['Review'];
export type ReviewFile = Schemas['ReviewFile'];
export type ReviewDiff = Schemas['ReviewDiff'];
export type Usage = Schemas['Usage'];
export type Chat = Schemas['Chat'];
export type Message = Schemas['Message'];
export type Plan = Schemas['Plan'];
export type Fact = Schemas['Fact'];
export type FactSource = Schemas['FactSource'];
export type MemoryGraph = Schemas['MemoryGraph'];
export type Drift = Schemas['Drift'];
export type Blueprint = Schemas['Blueprint'];
export type NotifyStatus = Schemas['NotifyStatus'];
export type NoteAccess = Schemas['NoteAccess'];
export type NotePageText = Schemas['NotePageText'];
export type MemorySave = Schemas['MemorySave'];
export type BrainRoot = Schemas['BrainRoot'];
export type BrainFile = Schemas['BrainFile'];
export type Library = Schemas['Library'];
export type Folder = Schemas['Folder'];
export type MemoryBank = Schemas['MemoryBank'];
export type MemoryTag = Schemas['MemoryTag'];
export type MemoryResult = Schemas['MemoryResult'];
export type MemorySearchResult = Schemas['MemorySearchResult'];

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function send(path: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, init);
  } catch {
    throw new ApiError('Koneksi terputus. Cek internet atau Tailscale.', 0);
  }
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  if (res.status === 401 && location.pathname !== '/login') location.replace(`/login?next=${encodeURIComponent(location.pathname)}`);
  throw new ApiError(data?.error?.message ?? `Permintaan gagal (HTTP ${res.status}).`, res.status);
}

export async function api<T>(path: string, method = 'GET', body?: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await send(path, { method, headers: { 'content-type': 'application/json', 'x-workspace': '1', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res.json() as Promise<T>;
}
export const download = (path: string) => send(path, { headers: { 'x-workspace': '1' } });
export const upload = (path: string, data: Blob | string) => send(path, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-workspace': '1' }, body: data }).then((r) => r.json() as Promise<{ mtime: number }>);

/** Polls while the tab is visible and keeps the last good data when a refresh fails. */
export function useApi<T>(path: string, every = 4000) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError>();
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const next = await api<T>(path);
      if (turn === latest.current) { setData(next); setError(undefined); }
    } catch (err) {
      if (turn === latest.current) setError(err as ApiError);
    }
  }, [path]);

  useEffect(() => {
    const tick = () => { if (!document.hidden) void refresh(); };
    void refresh();
    const timer = setInterval(tick, every);
    document.addEventListener('visibilitychange', tick);
    return () => { latest.current++; clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [refresh, every]);

  return { data, error, refresh };
}

/** Runs one mutation at a time and exposes its error for display next to the control. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setError(undefined);
    try { await fn(); return true; } catch (err) { setError((err as Error).message); return false; } finally { setBusy(false); }
  };
  return { busy, error, run };
}
