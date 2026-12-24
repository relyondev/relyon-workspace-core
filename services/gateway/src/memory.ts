import type { ActivityLog } from './activity.js';
import { AppError } from './errors.js';
import type { Fact } from './knowledge.js';
import { maskSecrets } from './reviews.js';

/**
 * Akses ke Hindsight. Semuanya membaca, kecuali retain dan forget, yang hanya dipanggil notes.ts setelah aturan simpan.
 * Pencarian wajib memakai tag: tanpa tag, rerank di CPU server Google makan 85-93 detik, dan proxy dashboard memutus di 60 detik.
 */
export const BANK_ID = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u;
/** Di bawah batas 60 detik proxy dashboard, supaya Mike dapat pesan yang jelas, bukan error proxy. */
export const SEARCH_TIMEOUT_MS = 55_000;
const CALL_TIMEOUT_MS = 10_000;
const MAX_RESULTS = 50;
const SNAPSHOT_MS = 60_000;
const MAX_FACTS = 20_000;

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

  // Potret seluruh bank (sekitar 1.500 catatan terbaca dalam 0,3 detik), disimpan sebentar supaya pindah halaman tidak membaca ulang.
  const shots = new Map<string, { at: number; facts: Promise<Fact[]> }>();
  function facts(bank: string): Promise<Fact[]> {
    const path = bankPath(bank); const old = shots.get(bank);
    if (old && Date.now() - old.at < SNAPSHOT_MS) return old.facts;
    const read = (async () => {
      const out: Fact[] = [];
      for (let offset = 0; offset < MAX_FACTS;) {
        const page = await call(`${path}/memories/list?limit=500&offset=${offset}`, {}, 20_000);
        const items: Json[] = Array.isArray(page.items) ? page.items : [];
        for (const m of items) if (typeof m.id === 'string' && typeof m.text === 'string' && (m.state ?? 'valid') === 'valid') out.push({
          id: m.id, text: m.text, type: str(m.fact_type) ?? 'world', document_id: str(m.document_id) || null, at: str(m.mentioned_at),
          tags: Array.isArray(m.tags) ? m.tags.filter((t: unknown) => typeof t === 'string') : [], sources: Array.isArray(m.source_memory_ids) ? m.source_memory_ids.map(String) : [],
          entities: String(m.entities ?? '').split(',').map((e) => e.trim()).filter(Boolean),
        });
        offset += items.length;
        if (!items.length || offset >= (num(page.total) ?? 0)) break;
      }
      return out;
    })();
    shots.set(bank, { at: Date.now(), facts: read });
    read.catch(() => shots.delete(bank));
    return read;
  }

  /** Dari mana sebuah catatan berasal: potongan dokumen aslinya, atau catatan yang disimpulkan menjadi observasi ini. */
  async function source(bank: string, id: string) {
    const path = bankPath(bank);
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new AppError('bad_request', 'ID catatan tidak valid.');
    const all = await facts(bank); const fact = all.find((f) => f.id === id);
    if (!fact) throw new AppError('not_found', 'Catatan tidak ditemukan.');
    const from = fact.sources.map((s) => all.find((f) => f.id === s)).filter((f): f is Fact => !!f).slice(0, 20);
    let excerpt: string | null = null;
    if (fact.document_id) {
      const chunk = str((await call(`${path}/memories/${encodeURIComponent(id)}`)).chunk_id);
      const chunks = await call(`${path}/documents/${encodeURIComponent(fact.document_id)}/chunks?limit=100`).catch(() => null);
      const items: Json[] = Array.isArray(chunks?.items) ? chunks.items : [];
      const text = str(items.find((c) => c.chunk_id === chunk)?.chunk_text);
      excerpt = text ? maskSecrets(text).slice(0, 12_000) : null;
    }
    return { fact, excerpt, from };
  }

  /** Teks disimpan utuh (strategi chunks), bukan diekstrak LLM: LLM lokal lambat dan sering timeout. */
  async function retain(bank: string, item: { content: string; document_id: string; context: string; tags: string[]; entities: { text: string }[]; metadata: Record<string, string> }) {
    const data = await call(`${bankPath(bank)}/memories`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ ...item, strategy: 'arsip-utuh' }], async: false }) }, 30_000);
    if (data.success !== true) throw new AppError('unavailable', 'Hindsight tidak menyimpan catatan ini.');
    shots.delete(bank);
  }
  async function forget(bank: string, documentId: string) {
    await call(`${bankPath(bank)}/documents/${encodeURIComponent(documentId)}`, { method: 'DELETE' }, 30_000).catch((err) => { if (!(err instanceof AppError && err.code === 'not_found')) throw err; });
    shots.delete(bank);
  }

  return { banks, tags, search, facts, source, retain, forget, configured: Boolean(base) };
}
export type Memory = ReturnType<typeof createMemory>;
