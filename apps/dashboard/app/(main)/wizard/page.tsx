'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AGENT_NAMES } from '@/components/tasks';
import { Empty, ErrorText, Load, Status } from '@/components/ui';
import { WorkflowCanvas } from '@/components/workflow-canvas';
import { api, useAction, useApi, type Plan } from '@/lib/api';
import { ago, type Tone } from '@/lib/format';

function state(p: Plan): { label: string; tone: Tone } {
  if (p.started) return { label: 'Dijalankan', tone: 'good' };
  if (p.status === 'blocked') return { label: 'Nunggu lo', tone: 'ask' };
  if (p.status === 'queued' || p.status === 'running') return { label: 'Menyusun', tone: 'live' };
  return p.steps.length ? { label: 'Siap dijalankan', tone: 'ask' } : { label: 'Perlu diperbaiki', tone: 'bad' };
}

function PlanCard({ plan, onDone }: { plan: Plan; onDone: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const s = state(plan); const step = plan.steps.find((x) => x.id === picked) ?? plan.steps[0];
  const act = async (fn: () => Promise<unknown>) => { if (await run(fn)) { setText(''); onDone(); } };
  return (
    <li className="panel flex flex-col gap-4 p-5">
      <div className="flex items-start justify-between gap-4"><div className="min-w-0"><h2 className="wrap-any line-clamp-3 text-base!">{plan.request}</h2><p className="text-sm text-soft">{plan.project && `Project ${plan.project}, `}{ago(plan.created_at)}. <Link className="text-accent underline underline-offset-4" href={`/chats/${plan.id}`}>Percakapan</Link></p></div><Status tone={s.tone}>{s.label}</Status></div>
      {plan.status === 'blocked' && <p className="text-sm">Agent bertanya dulu sebelum menyusun rencana. Jawab di percakapannya.</p>}
      {plan.problem && <p className="text-sm text-bad">{plan.problem}</p>}
      {step && <>
        <WorkflowCanvas steps={plan.steps} selected={step.id} onSelect={setPicked} />
        <div><p className="font-semibold">{step.title}</p><p className="text-sm text-soft">{step.agent ? AGENT_NAMES[step.agent] : 'Agent yang siap'}</p><p className="wrap-any mt-1 max-h-48 overflow-auto whitespace-pre-wrap text-sm">{step.body}</p></div>
      </>}
      {plan.started ? plan.workflow_id && <Link className="btn self-start" href={`/workflows/${plan.workflow_id}`}>Lihat jalannya</Link> : (plan.status === 'completed' || plan.status === 'failed') && (
        <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void act(() => api(`/wizard/${plan.id}/revise`, 'POST', { text })); }}>
          <textarea className="field min-h-16" aria-label="Ubah rencana" placeholder="Mau diubah apanya?" maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">{plan.steps.length > 0 && <button type="button" className="btn btn-main" disabled={busy} onClick={() => act(() => api(`/wizard/${plan.id}/start`, 'POST'))}>Jalankan {plan.steps.length} langkah</button>}<button className="btn" disabled={busy || text.trim().length < 3}>Minta ubah rencana</button></div>
        </form>)}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

export default function Wizard() {
  const { data, error, refresh } = useApi<{ plans: Plan[] }>('/wizard');
  const [f, setF] = useState({ text: '', project: '' });
  const { busy, error: failed, run } = useAction();
  const submit = async (e: React.FormEvent) => { e.preventDefault(); if (await run(() => api('/wizard', 'POST', { text: f.text, project: f.project || undefined }))) { setF({ ...f, text: '' }); void refresh(); } };
  return (
    <>
      <h1>Wizard</h1>
      <p className="mb-5 mt-2 max-w-prose text-soft">Tulis yang lo mau. Agent memecahnya jadi langkah dan memilih agent untuk tiap langkah. Belum ada yang dikerjakan sampai lo menekan Jalankan.</p>
      <form onSubmit={submit} className="panel mb-6 flex flex-col gap-4 p-5">
        <textarea className="field min-h-24" aria-label="Permintaan" placeholder="Bikin halaman kontak dengan form yang masuk ke email" required minLength={3} maxLength={15000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
        <label className="flex items-center gap-2 text-sm text-soft">Project<input className="field w-48" placeholder="boleh kosong" maxLength={60} pattern="[a-z0-9][a-z0-9\-]*" title="Huruf kecil, angka, dan tanda hubung" value={f.project} onChange={(e) => setF({ ...f, project: e.target.value.trim() })} /></label>
        <ErrorText>{failed}</ErrorText>
        <div><button className="btn btn-main" disabled={busy || f.text.trim().length < 3}>{busy ? 'Mengirim…' : 'Susun rencana'}</button></div>
      </form>
      <Load data={data} error={error} retry={refresh}>{data?.plans.length ? <ul className="flex flex-col gap-4">{data.plans.map((p) => <PlanCard key={p.id} plan={p} onDone={refresh} />)}</ul> : <Empty title="Belum ada rencana" />}</Load>
    </>
  );
}
