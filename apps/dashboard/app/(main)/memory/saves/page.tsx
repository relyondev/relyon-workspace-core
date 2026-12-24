'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AGENT_NAMES } from '@/components/tasks';
import { Empty, ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type MemorySave } from '@/lib/api';
import { ago, type Tone } from '@/lib/format';

const STATE: Record<MemorySave['status'], [string, Tone]> = { saved: ['Tersimpan', 'good'], rejected: ['Ditolak', 'ask'], failed: ['Gagal', 'bad'], deleted: ['Dihapus', 'mute'] };
const who = (by: string) => (by === 'mike' ? 'Mike' : (AGENT_NAMES[by as keyof typeof AGENT_NAMES] ?? by));

export default function Saves() {
  const { data, error, refresh } = useApi<{ saves: MemorySave[] }>('/memory/saves', 15_000);
  const [confirm, setConfirm] = useState<string>();
  const { busy, error: failed, run } = useAction();
  const remove = async (id: string) => { if (await run(() => api(`/memory/saves/${id}`, 'DELETE'))) { setConfirm(undefined); void refresh(); } };
  return (
    <>
      <h1>Simpanan agent</h1>
      <p className="mb-5 mt-2 max-w-prose text-soft">Agent menyimpan keputusan dan fakta project di akhir task, supaya agent lain bisa memakainya. Secret, data pelanggan, dan urusan pribadi ditolak, dan isi yang ditolak tidak dicatat.</p>
      <ErrorText>{failed}</ErrorText>
      <Load data={data} error={error} retry={refresh}>
        {data && (data.saves.length ? <ul className="panel divide-y divide-line">{data.saves.map((s) => (
          <li key={s.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="wrap-any min-w-0 flex-1">{s.status === 'saved' ? (s.text ?? 'Isinya belum terbaca dari Hindsight.') : s.status === 'deleted' ? 'Catatan sudah dihapus dari memory.' : `${s.reason}.`}</p>
              <Status tone={STATE[s.status][1]}>{STATE[s.status][0]}</Status>
            </div>
            <p className="mt-2 text-sm text-soft">{who(s.by)}, {s.kind} project {s.project}, {ago(s.at)}{s.task_id && <>. <Link className="text-accent underline underline-offset-4" href={`/chats/${s.task_id}`}>Lihat task</Link></>}</p>
            {s.status === 'saved' && (confirm === s.id
              ? <div className="mt-3 flex flex-wrap items-center gap-2"><p className="text-sm">Hapus permanen dari memory?</p><button className="btn" disabled={busy} onClick={() => remove(s.id)}>Hapus</button><button className="btn" onClick={() => setConfirm(undefined)}>Batal</button></div>
              : <button className="mt-1 min-h-9 text-sm text-accent underline underline-offset-4" onClick={() => setConfirm(s.id)}>Hapus dari memory</button>)}
          </li>))}</ul> : <Empty title="Belum ada simpanan">Catatan muncul di sini setelah agent menyelesaikan task yang punya project.</Empty>)}
      </Load>
    </>
  );
}
