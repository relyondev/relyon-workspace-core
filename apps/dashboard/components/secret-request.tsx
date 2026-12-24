'use client';
import { api, useAction, type SecretRequest } from '@/lib/api';

/** Same card as an agent question: this is a decision only Mike can make. */
export function RequestCard({ request: r, onDone }: { request: SecretRequest; onDone: () => void }) {
  const { busy, error, run } = useAction();
  const send = async (decision: string) => { if (await run(() => api(`/secret-requests/${r.id}/decide`, 'POST', { decision }))) onDone(); };
  return (
    <article className="panel p-5">
      <p className="wrap-any text-lg leading-snug">{r.client} {r.action === 'read' ? 'minta pakai' : 'mau simpan'} {r.names.length} secret di {r.project}</p>
      <p className="wrap-any mt-2 font-mono text-sm leading-relaxed">{r.names.join(', ')}</p>
      <p className="wrap-any mt-2 max-w-[65ch] text-soft">Alasannya: {r.reason}</p>
      {r.action === 'push' && <p className="mt-2 text-sm">Nama yang sudah ada akan diganti nilainya.</p>}
      <div className="mt-5 flex flex-wrap gap-2 md:gap-3">
        {r.action === 'read' ? <><button className="btn btn-main" disabled={busy} onClick={() => send('once')}>Izinkan sekali</button><button className="btn" disabled={busy} onClick={() => send('hour')}>1 jam</button></>
          : <button className="btn btn-main" disabled={busy} onClick={() => send('save')}>Simpan</button>}
        <button className="btn" disabled={busy} onClick={() => send('deny')}>Tolak</button>
      </div>
      {error && <p role="alert" className="mt-3 font-medium">{error}</p>}
    </article>
  );
}
