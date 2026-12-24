'use client';
import { useEffect, useState } from 'react';
import { Confirm } from './confirm';
import { ErrorText, Load, Status } from './ui';
import { api, useAction, useApi, type Review, type ReviewDiff, type ReviewFile, type Task } from '@/lib/api';
import { CHANGE, REVIEW, clock } from '@/lib/format';

const DECISION = { approved: 'Disetujui', rejected: 'Ditolak', revision: 'Minta revisi' } as const;

function DiffView({ taskId, file }: { taskId: string; file: ReviewFile }) {
  const [diff, setDiff] = useState<ReviewDiff>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api<ReviewDiff>(`/tasks/${taskId}/review/diff?file=${encodeURIComponent(file.path)}`).then((d) => live && setDiff(d), (e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [taskId, file.path]);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!diff) return <p role="status" className="p-3 text-sm text-soft">Memuat…</p>;
  if (diff.binary) return <p className="p-3 text-sm text-soft">Berkas biner, isinya tidak ditampilkan.</p>;
  return (
    <div className="overflow-auto rounded-xl bg-page">
      <pre className="min-w-max p-3 font-mono text-xs leading-5">
        {diff.diff.split('\n').map((line, i) => {
          const tone = line.startsWith('+') && !line.startsWith('+++') ? 'text-good' : line.startsWith('-') && !line.startsWith('---') ? 'text-bad' : line.startsWith('@@') || /^(diff|index|---|\+\+\+) /.test(line) ? 'text-soft' : '';
          return <span key={i} className={`block ${tone}`}>{line || ' '}</span>;
        })}
      </pre>
      {diff.truncated && <p className="px-3 pb-3 text-sm text-warn">Diff terlalu panjang, bagian akhirnya dipotong.</p>}
    </div>
  );
}

function Files({ taskId, files }: { taskId: string; files: ReviewFile[] }) {
  const [open, setOpen] = useState<string>();
  if (!files.length) return <p className="text-sm text-soft">Tidak ada file yang berubah.</p>;
  return (
    <ul className="divide-y divide-line border-y border-line">
      {files.map((f) => (
        <li key={f.path} className="py-2">
          <button className="flex min-h-11 w-full items-center justify-between gap-3 text-left" aria-expanded={open === f.path} onClick={() => setOpen(open === f.path ? undefined : f.path)}>
            <span className="flex min-w-0 items-center gap-2"><Status tone={CHANGE[f.status].tone}>{CHANGE[f.status].label}</Status><span className="wrap-any font-mono text-sm">{f.path}</span></span>
            <span className="shrink-0 font-mono text-xs text-soft">{f.additions === null ? 'biner' : <><span className="text-good">+{f.additions}</span> <span className="text-bad">−{f.deletions}</span></>}</span>
          </button>
          {open === f.path && <DiffView taskId={taskId} file={f} />}
        </li>
      ))}
    </ul>
  );
}

function Revision({ taskId, onDone }: { taskId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  if (!open) return <button className="btn" onClick={() => setOpen(true)}>Minta revisi</button>;
  return (
    <form className="flex w-full flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/tasks/${taskId}/review/revision`, 'POST', { note }))) { setOpen(false); setNote(''); onDone(); } }}>
      <textarea className="field min-h-24" aria-label="Catatan revisi" required minLength={3} maxLength={5000} autoFocus placeholder="Apa yang perlu diubah agent?" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap gap-2"><button className="btn btn-main" disabled={busy || note.trim().length < 3}>{busy ? 'Mengirim…' : 'Kirim revisi'}</button><button type="button" className="btn" onClick={() => setOpen(false)}>Batal</button></div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

/** Perubahan yang dibuat agent di branch sendiri: lihat file dan isinya, lalu setujui, minta revisi, atau tolak. */
export function ReviewPanel({ task, onDone }: { task: Task; onDone: () => void }) {
  const { data, error, refresh } = useApi<Review>(`/tasks/${task.id}/review`, 30_000);
  // Status task berubah (selesai, atau diminta revisi): baca ulang tanpa menunggu polling.
  useEffect(() => { void refresh(); }, [task.status, task.updated_at, refresh]);
  const done = () => { void refresh(); onDone(); };
  return (
    <section className="panel flex flex-col gap-4 p-5" aria-label="Review perubahan">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2>Review perubahan</h2>{data && <Status tone={REVIEW[data.state].tone}>{REVIEW[data.state].label}</Status>}</div>
      <Load data={data} error={error} retry={refresh}>
        {data && (
          <>
            {data.message && <p className="text-sm text-soft">{data.message}</p>}
            {data.state === 'pending' && (
              <>
                <p className="text-sm text-soft">Branch <span className="font-mono">{data.branch}</span> akan digabung ke <span className="font-mono">{data.base}</span>. Sampai disetujui, branch utama tidak berubah.</p>
                {data.warnings.length > 0 && (
                  <div role="alert" className="rounded-xl border border-warn p-3 text-sm">
                    <p className="font-semibold">Ada file yang mirip menyimpan secret</p>
                    <ul className="mt-1 list-disc pl-5">{data.warnings.map((w) => <li key={w.path} className="wrap-any"><span className="font-mono">{w.path}</span>: {w.reason}</li>)}</ul>
                    <p className="mt-1 text-soft">Nilainya disamarkan di tampilan. Periksa filenya sebelum menyetujui.</p>
                  </div>
                )}
                <Files taskId={task.id} files={data.files} />
                {data.blocker && <p className="text-sm font-medium text-warn">{data.blocker}</p>}
                <div className="flex flex-wrap items-start gap-2">
                  {data.can_approve && <Confirm label="Setujui dan gabung" sure={`Ya, gabung ke ${data.base}`} action={async () => { await api(`/tasks/${task.id}/review/approve`, 'POST'); done(); }} />}
                  <Revision taskId={task.id} onDone={done} />
                  <Confirm label="Tolak" sure="Ya, tolak perubahan ini" action={async () => { await api(`/tasks/${task.id}/review/reject`, 'POST', {}); done(); }} />
                </div>
              </>
            )}
            {data.state === 'unavailable' && <div><Confirm label="Tolak" sure="Ya, tandai ditolak" action={async () => { await api(`/tasks/${task.id}/review/reject`, 'POST', {}); done(); }} /></div>}
            {data.decisions.length > 0 && (
              <ul className="divide-y divide-line border-t border-line text-sm">
                {data.decisions.map((d, i) => <li key={i} className="wrap-any py-2"><span className="font-semibold">{DECISION[d.decision]}</span>, {d.by}, {clock(d.at)}{d.note && <span className="text-soft">. {d.note}</span>}{d.merged_commit && <span className="font-mono text-soft"> ({d.merged_commit.slice(0, 7)})</span>}</li>)}
              </ul>
            )}
          </>
        )}
      </Load>
    </section>
  );
}
