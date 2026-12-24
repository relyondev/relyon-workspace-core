import type { ActivityLog } from './activity.js';
import { AppError } from './errors.js';

/**
 * Akses baca saja ke Hindsight. Hanya GET untuk daftar bank, statistik, dan tag, serta satu POST recall (membaca, tidak menulis).
 * Pencarian wajib memakai tag: tanpa tag, rerank di CPU server Google makan 85-93 detik, dan proxy dashboard memutus di 60 detik.
 */
export const BANK_ID = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u;
/** Di bawah batas 60 detik proxy dashboard, supaya Mike dapat pesan yang jelas, bukan error proxy. */
export const SEARCH_TIMEOUT_MS = 55_000;
const CALL_TIMEOUT_MS = 10_000;
const MAX_RESULTS = 50;

export type MemoryBank = {
  id: string; name: string; facts: number; documents: number | null; observations: number | null; last_write_at: string | null;
  pending_operations: number | null; failed_operations: number | null; pending_consolidation: number | null; failed_consolidation: number | null;
};
export type MemoryTag = { tag: string; count: number };
export type MemoryResult = {
  id: string; text: string; type: string | null; tags: string[]; context: string | null;
  document_id: string | null; occurred_start: string | null; mentioned_at: string | null;
};
export type MemorySearch = { query: string; tags: string[]; match: 'any' | 'all' };

type Json = Record<string, any>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export function createMemory(
  opts: { baseUrl?: string; fetch?: typeof fetch; searchTimeoutMs?: number },
  log: Pick<ActivityLog, 'write'>,
) {
  const base = opts.baseUrl?.trim().replace(/\/+$/, '') || undefined;
  const doFetch = opts.fetch ?? fetch;
  const searchTimeout = opts.searchTimeoutMs ?? SEARCH_TIMEOUT_MS;
  // Satu pencarian sekali jalan: tiap pencarian membebani CPU Hindsight yang dipakai bersama layanan lain.
  let searching = false;

  function bankPath(id: string): string {
    if (!BANK_ID.test(id)) throw new AppError('bad_request', 'ID bank tidak valid.');
    return `/v1/default/banks/${encodeURIComponent(id)}`;
  }

  /** Isi respons error dari Hindsight tidak pernah diteruskan: bisa memuat detail internal atau potongan memory. */
  async function call(path: string, init: RequestInit = {}, timeoutMs = CALL_TIMEOUT_MS): Promise<Json> {
    if (!base) throw new AppError('unavailable', 'Hindsight belum dihubungkan. Isi HINDSIGHT_URL di environment gateway.');
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new AppError('unavailable', timedOut ? `Hindsight tidak menjawab dalam ${Math.round(timeoutMs / 1000)} detik.` : 'Hindsight tidak bisa dihubungi.');
    }
    if (res.status === 404) { await res.body?.cancel(); throw new AppError('not_found', 'Bank tidak ditemukan di Hindsight.'); }
    if (!res.ok) { await res.body?.cancel(); throw new AppError('unavailable', `Hindsight menjawab HTTP ${res.status}.`); }
    try {
      return (await res.json()) as Json;
    } catch {
      throw new AppError('unavailable', 'Jawaban Hindsight tidak bisa dibaca.');
    }
  }

  async function banks(): Promise<MemoryBank[]> {
    const list = await call('/v1/default/banks');
    const rows: Json[] = Array.isArray(list.banks) ? list.banks.slice(0, 20) : [];
    // Statistik per bank itu tambahan. Kalau gagal, bank tetap tampil dan angkanya kosong, bukan error.
    return Promise.all(rows.map(async (b): Promise<MemoryBank> => {
      const id = String(b.bank_id ?? b.id ?? '');
      const stats = BANK_ID.test(id) ? await call(`${bankPath(id)}/stats`).catch(() => null) : null;
      return {
        id, name: str(b.name) ?? id, facts: num(stats?.total_nodes) ?? num(b.fact_count) ?? 0,
        documents: num(stats?.total_documents), observations: num(stats?.total_observations),
        last_write_at: str(stats?.last_memory_write_at),
        pending_operations: num(stats?.pending_operations), failed_operations: num(stats?.failed_operations),
        pending_consolidation: num(stats?.pending_consolidation), failed_consolidation: num(stats?.failed_consolidation),
      };
    }));
  }

  async function tags(bank: string): Promise<MemoryTag[]> {
    const data = await call(`${bankPath(bank)}/tags?limit=100`);
    const items: Json[] = Array.isArray(data.items) ? data.items : [];
    return items
      .filter((t) => typeof t.tag === 'string' && typeof t.count === 'number')
      .map((t) => ({ tag: t.tag as string, count: t.count as number }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  async function search(bank: string, input: MemorySearch, by: string): Promise<{ results: MemoryResult[]; took_ms: number }> {
    const path = bankPath(bank);
    if (!input.query.trim() || input.query.length > 500) throw new AppError('bad_request', 'Pertanyaan harus 1 sampai 500 karakter.');
    if (!input.tags.length || input.tags.length > 10) throw new AppError('bad_request', 'Pilih 1 sampai 10 tag. Pencarian tanpa tag terlalu lama.');
    if (searching) throw new AppError('rate_limited', 'Pencarian lain masih berjalan. Tunggu sampai selesai.');
    searching = true;
    const started = Date.now();
    try {
      const data = await call(`${path}/memories/recall`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        // *_strict membuang memory tanpa tag: itu yang bikin pencarian tetap cepat.
        body: JSON.stringify({ query: input.query, tags: input.tags, tags_match: input.match === 'all' ? 'all_strict' : 'any_strict', budget: 'low', max_tokens: 2048 }),
      }, searchTimeout);
      const rows: Json[] = Array.isArray(data.results) ? data.results.slice(0, MAX_RESULTS) : [];
      const results = rows.filter((r) => typeof r.id === 'string' && typeof r.text === 'string').map((r): MemoryResult => ({
        id: r.id, text: r.text, type: str(r.type), tags: Array.isArray(r.tags) ? r.tags.filter((t: unknown) => typeof t === 'string') : [],
        context: str(r.context), document_id: str(r.document_id), occurred_start: str(r.occurred_start), mentioned_at: str(r.mentioned_at),
      }));
      const took_ms = Date.now() - started;
      // Teks pertanyaan sengaja tidak dicatat: bisa memuat apa saja. Cukup bank, tag, dan jumlah hasil.
      await log.write({ actor: by, action: 'memory.search', target: bank, detail: `tag: ${input.tags.join(', ')} (${input.match}); ${results.length} hasil, ${(took_ms / 1000).toFixed(1)} dtk` });
      return { results, took_ms };
    } catch (err) {
      await log.write({ actor: by, action: 'memory.search', target: bank, detail: `tag: ${input.tags.join(', ')}; ${err instanceof AppError ? err.message : 'gagal'}`, outcome: 'error' }).catch(() => undefined);
      throw err;
    } finally {
      searching = false;
    }
  }

  return { banks, tags, search, configured: Boolean(base) };
}
export type Memory = ReturnType<typeof createMemory>;
