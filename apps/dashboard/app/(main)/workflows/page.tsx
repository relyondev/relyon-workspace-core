'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AddButton, Empty, ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type Workflow } from '@/lib/api';
import { FLOW, clock } from '@/lib/format';

function Form() {
  const router = useRouter();
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    await run(async () => {
      // Alur baru mulai dengan satu langkah. Sisanya disusun di editor.
      const made = await api<Workflow>('/workflows', 'POST', { name, description: '', project: null, steps: [{ id: 's1', title: 'Langkah pertama', body: '', agent: null, parent: null }] });
      router.push(`/workflows/${made.id}`);
    });
  };
  return (
    <form onSubmit={submit} className="panel mb-6 flex flex-col gap-4 p-5">
      <label className="font-semibold">Nama alur<input className="field mt-1 font-normal" required minLength={2} maxLength={60} autoFocus placeholder="Laporan penjualan harian" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <ErrorText>{error}</ErrorText>
      <div><button className="btn btn-main" disabled={busy}>{busy ? 'Membuat…' : 'Buat alur'}</button></div>
    </form>
  );
}

export default function Workflows() {
  const { data, error, refresh } = useApi<{ workflows: Workflow[] }>('/workflows', 8000);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-4"><h1>Alur</h1><AddButton label="Buat alur" open={adding} onClick={() => setAdding(!adding)} /></div>
      <p className="mb-5 max-w-prose text-soft">Rangkaian langkah yang dikerjakan agent satu per satu. Tiap langkah jadi task, dan hasilnya dibawa ke langkah berikutnya.</p>
      {adding && <Form />}
      <Load data={data} error={error} retry={refresh}>
        {data?.workflows.length ? (
          <ul className="flex flex-col gap-3">
            {data.workflows.map((w) => (
              <li key={w.id} className="panel p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="wrap-any text-base!"><Link className="underline-offset-4 hover:underline" href={`/workflows/${w.id}`}>{w.name}</Link></h2>
                    <p className="text-sm text-soft">{w.steps.length} langkah, versi {w.version}{w.last_run && `. Terakhir jalan ${clock(w.last_run.started_at)}`}</p>
                  </div>
                  {w.last_run && <Status tone={FLOW[w.last_run.status].tone}>{FLOW[w.last_run.status].label}</Status>}
                </div>
                {w.description && <p className="wrap-any mt-2 text-sm">{w.description}</p>}
              </li>
            ))}
          </ul>
        ) : <Empty title="Belum ada alur">Buat satu, lalu tambah langkah di editornya.</Empty>}
      </Load>
    </>
  );
}
