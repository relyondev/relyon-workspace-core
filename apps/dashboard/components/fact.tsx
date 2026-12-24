'use client';
import { useEffect, useState } from 'react';
import { ErrorText } from './ui';
import { api, type Fact, type FactSource } from '@/lib/api';

export const BANK = 'relyon';
const TYPES: Record<string, string> = { world: 'Fakta', observation: 'Kesimpulan', experience: 'Pengalaman', opinion: 'Pendapat' };

/** Potongan dokumen asli, atau catatan yang mendasari sebuah kesimpulan. */
export function Source({ id, bank = BANK }: { id: string; bank?: string }) {
  const [data, setData] = useState<FactSource>(); const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true; setData(undefined); setError(undefined);
    api<FactSource>(`/memory/banks/${encodeURIComponent(bank)}/memories/${id}/source`).then((d) => live && setData(d), (e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [id, bank]);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return <p role="status" className="text-sm text-soft">Memuat…</p>;
  return (
    <div className="mt-3 rounded-xl bg-page p-4 text-sm">
      {data.fact.document_id && <p className="wrap-any mb-2 font-mono text-xs text-soft">{data.fact.document_id}</p>}
      {data.excerpt && <p className="wrap-any max-h-80 overflow-auto whitespace-pre-wrap">{data.excerpt}</p>}
      {data.from.length > 0 && <><p className="mb-2 text-soft">Disimpulkan dari {data.from.length} catatan:</p><ul className="flex flex-col gap-3">{data.from.map((f) => <li key={f.id} className="wrap-any">{f.text}<span className="block font-mono text-xs text-soft">{f.document_id}</span></li>)}</ul></>}
      {!data.excerpt && !data.from.length && <p className="text-soft">Dokumen aslinya tidak tersimpan di Hindsight.</p>}
    </div>
  );
}

export function FactCard({ fact, bank }: { fact: Fact; bank?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <p className="wrap-any whitespace-pre-wrap">{fact.text}</p>
      <p className="wrap-any mt-2 text-sm text-soft">{TYPES[fact.type] ?? fact.type}, {fact.document_id ? <span className="font-mono text-xs">{fact.document_id}</span> : `dari ${fact.sources.length} catatan`}</p>
      <button type="button" className="mt-1 min-h-9 text-sm text-accent underline underline-offset-4" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Tutup sumber' : 'Lihat sumber'}</button>
      {open && <Source id={fact.id} bank={bank} />}
    </div>
  );
}
