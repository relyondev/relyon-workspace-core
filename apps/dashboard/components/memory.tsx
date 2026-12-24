'use client';
import { useState } from 'react';
import { FactCard, Source } from './fact';
import { Empty, ErrorText, Load, Status } from './ui';
import { api, useAction, useApi, type Fact, type MemoryBank, type MemoryResult, type MemorySearchResult, type MemoryTag } from '@/lib/api';
import { clock } from '@/lib/format';

const nf = new Intl.NumberFormat('id-ID');
const count = (v: number | null) => (v === null ? '?' : nf.format(v));
const SHOWN_TAGS = 40;
const LONG = 400;

/** Antrean atau kegagalan pemrosesan di Hindsight. Pencarian tetap jalan, tapi hasilnya bisa belum lengkap. */
function backlog(b: MemoryBank): string | null {
  const parts = [
    b.failed_operations ? `${nf.format(b.failed_operations)} operasi gagal` : '',
    b.failed_consolidation ? `${nf.format(b.failed_consolidation)} konsolidasi gagal` : '',
    b.pending_consolidation ? `${nf.format(b.pending_consolidation)} menunggu konsolidasi` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

function Text({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG;
  return (
    <>
      <p className="wrap-any whitespace-pre-wrap">{long && !open ? `${text.slice(0, LONG)}…` : text}</p>
      {long && <button type="button" className="mt-1 py-2 text-sm text-accent underline underline-offset-4" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Ringkas' : 'Selengkapnya'}</button>}
    </>
  );
}

function Result({ r, bank }: { r: MemoryResult; bank: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {r.type && <Status tone="mute">{r.type}</Status>}
        {r.mentioned_at && <span className="text-sm text-soft">{clock(r.mentioned_at)}</span>}
      </div>
      <Text text={r.text} />
      {r.context && <p className="mt-2 text-sm text-soft wrap-any">{r.context}</p>}
      {r.tags.length > 0 && <p className="mt-2 text-sm text-soft wrap-any">{r.tags.join(' · ')}</p>}
      {r.document_id && <p className="mt-1 font-mono text-xs text-soft wrap-any">{r.document_id}</p>}
      <button type="button" className="mt-1 min-h-9 text-sm text-accent underline underline-offset-4" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Tutup sumber' : 'Lihat sumber'}</button>
      {open && <Source id={r.id} bank={bank} />}
    </li>
  );
}

/** Pencarian kata: seluruh bank, tanpa tag, hasilnya langsung. */
function Find({ bank }: { bank: MemoryBank }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; results: Fact[] }>();
  const { busy, error, run } = useAction();
  const submit = (e: React.FormEvent) => { e.preventDefault(); void run(async () => { const res = await api<{ results: Fact[] }>(`/memory/banks/${encodeURIComponent(bank.id)}/find?q=${encodeURIComponent(q.trim())}`); setFound({ q: q.trim(), ...res }); }); };
  return (
    <section className="mt-6">
      <form onSubmit={submit} className="flex gap-2"><input className="field" aria-label={`Cari kata di ${bank.name}`} placeholder="Cari kata di semua catatan" required minLength={2} maxLength={200} value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn btn-main" disabled={busy || q.trim().length < 2}>{busy ? 'Mencari…' : 'Cari'}</button></form>
      <ErrorText>{error}</ErrorText>
      {found && <div className="mt-4"><p role="status" className="mb-3 text-sm text-soft">{found.results.length === 50 ? '50 hasil teratas' : `${found.results.length} hasil`} untuk “{found.q}”.</p>{found.results.length ? <ul className="panel divide-y divide-line">{found.results.map((f) => <li key={f.id} className="p-4"><FactCard fact={f} bank={bank.id} /></li>)}</ul> : <Empty title="Tidak ada yang cocok">Semua kata harus ada di catatannya. Coba lebih sedikit kata, atau cari menurut makna di bawah.</Empty>}</div>}
    </section>
  );
}

function Search({ bank }: { bank: MemoryBank }) {
  const tagsApi = useApi<{ tags: MemoryTag[] }>(`/memory/banks/${encodeURIComponent(bank.id)}/tags`, 60_000);
  const [picked, setPicked] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const [match, setMatch] = useState<'any' | 'all'>('any');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<MemorySearchResult & { tags: string[] }>();
  const { busy, error, run } = useAction();

  const tags = tagsApi.data?.tags ?? [];
  const shown = all ? tags : tags.slice(0, SHOWN_TAGS);
  const toggle = (t: string) => setPicked((p) => (p.includes(t) ? p.filter((x) => x !== t) : p.length < 10 ? [...p, t] : p));
  const ready = picked.length > 0 && query.trim().length > 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const chosen = picked;
    await run(async () => {
      setFound(undefined);
      const res = await api<MemorySearchResult>(`/memory/banks/${encodeURIComponent(bank.id)}/search`, 'POST', { query: query.trim(), tags: chosen, match });
      setFound({ ...res, tags: chosen });
    });
  };

  return (
    <form onSubmit={submit} className="panel mt-4 flex flex-col gap-5 p-5">
      <fieldset>
        <legend className="font-semibold">Tag <span className="font-normal text-soft">pilih 1 sampai 10</span></legend>
        <p className="mb-3 mt-1 max-w-[65ch] text-sm text-soft">Pencarian tanpa tag butuh lebih dari semenit di server sekarang, jadi wajib pilih tag. Makin sedikit tag, makin lama.</p>
        <Load data={tagsApi.data} error={tagsApi.error} retry={tagsApi.refresh}>
          {tags.length === 0 ? <p className="text-soft">Bank ini belum punya tag.</p> : (
            <div className="flex flex-wrap gap-2">
              {shown.map((t) => {
                const on = picked.includes(t.tag);
                return <button key={t.tag} type="button" aria-pressed={on} className={`btn ${on ? 'btn-main' : ''}`} onClick={() => toggle(t.tag)}>{t.tag}<span className="text-xs opacity-70">{nf.format(t.count)}</span></button>;
              })}
            </div>
          )}
          {tags.length > SHOWN_TAGS && <button type="button" className="mt-3 py-2 text-sm text-accent underline underline-offset-4" onClick={() => setAll(!all)}>{all ? 'Tampilkan lebih sedikit' : `Tampilkan semua ${tags.length} tag`}</button>}
        </Load>
      </fieldset>
      {picked.length > 1 && (
        <label className="font-semibold">Cocokkan
          <select className="field mt-1 font-normal" value={match} onChange={(e) => setMatch(e.target.value as 'any' | 'all')}>
            <option value="any">Salah satu tag</option><option value="all">Semua tag</option>
          </select>
        </label>
      )}
      <label className="font-semibold">Cari
        <input className="field mt-1 font-normal" required maxLength={500} placeholder="Apa yang mau diingat?" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn btn-main" disabled={busy || !ready}>{busy ? 'Mencari…' : 'Cari'}</button>
        {busy && <p role="status" className="text-sm text-soft">Biasanya sekitar 12 detik, maksimal 55 detik. Jangan tutup halaman ini.</p>}
        {!busy && picked.length === 0 && <p className="text-sm text-soft">Pilih minimal satu tag dulu.</p>}
      </div>
      {found && (
        <section aria-label="Hasil pencarian">
          <p role="status" className="mb-3">{found.results.length} hasil dalam {(found.took_ms / 1000).toFixed(1)} detik. Tag: {found.tags.join(', ')}.</p>
          {found.results.length === 0 ? <Empty title="Tidak ada yang cocok">Coba tag lain atau kata yang lebih umum.</Empty> : <ul className="panel divide-y divide-line">{found.results.map((r) => <Result key={r.id} r={r} bank={bank.id} />)}</ul>}
        </section>
      )}
    </form>
  );
}

export function MemoryBrowser() {
  const { data, error, refresh } = useApi<{ banks: MemoryBank[] }>('/memory/banks', 30_000);
  const [picked, setPicked] = useState<string>();
  const banks = data?.banks ?? [];
  const bank = banks.find((b) => b.id === picked) ?? banks.find((b) => b.id === 'relyon') ?? banks[0];
  return (
    <section className="mt-8">
      <h2>Bank</h2>
      <p className="mb-3 mt-1 max-w-[65ch] text-sm text-soft">Hanya baca. Catatan baru masuk dari agent dan bisa dicek di Simpanan.</p>
      <Load data={data} error={error} retry={refresh}>
        {banks.length === 0 ? <Empty title="Belum ada bank di Hindsight" /> : (
          <>
            <ul className="panel divide-y divide-line">
              {banks.map((b) => {
                const warn = backlog(b);
                const active = b.id === bank?.id;
                return (
                  <li key={b.id}>
                    <button type="button" aria-pressed={active} onClick={() => setPicked(b.id)} className="flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-2 p-4 text-left">
                      <span className="min-w-0 flex-1 basis-64">
                        <span className="block break-words font-semibold">{b.name}</span>
                        <span className="block text-sm text-soft">{count(b.facts)} fakta · {count(b.documents)} dokumen · {count(b.observations)} observasi{b.last_write_at ? ` · terakhir ditulis ${clock(b.last_write_at)}` : ''}</span>
                        {warn && <span className="block text-sm">{warn}. Hasil pencarian bisa belum lengkap.</span>}
                      </span>
                      {warn ? <Status tone="warn">Perlu dicek</Status> : <Status tone="good">Normal</Status>}
                      {active && <span className="sr-only">Bank terpilih</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
            {bank && <Find key={`cari-${bank.id}`} bank={bank} />}
            {bank && <details className="mt-6"><summary className="min-h-11 cursor-pointer py-2 font-semibold">Cari menurut makna <span className="font-normal text-soft">lebih lambat, sekitar 12 detik</span></summary><Search key={bank.id} bank={bank} /></details>}
          </>
        )}
      </Load>
    </section>
  );
}
