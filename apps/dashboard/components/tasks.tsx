'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { icon } from './shell-nav';
import { ErrorText, Status } from './ui';
import { api, useAction, type Task } from '@/lib/api';
import { TASK, ago } from '@/lib/format';

export const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' } as const;

export function NewTask({ onCreated }: { onCreated: () => void }) {
  const [title, setTitle] = useState('');
  const [agent, setAgent] = useState<keyof typeof AGENT_NAMES | ''>('');
  const [project, setProject] = useState('');
  const [review, setReview] = useState(false);
  const { busy, error, run } = useAction();
  // The key survives a failed attempt, so pressing again cannot create a duplicate.
  const key = useRef<string>(undefined);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    key.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    const ok = await run(() => api('/tasks', 'POST', { title, agent: agent || undefined, project: project || undefined, review: review && !!project ? true : undefined }, { 'idempotency-key': key.current! }));
    if (ok) { key.current = undefined; setTitle(''); onCreated(); }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="askbar"><span aria-hidden className="askbar-orbit" /><span aria-hidden className="askbar-face" />
        <div className="askbar-row">
          <input className="min-h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-soft md:text-sm" aria-label="Task baru" placeholder="Mau dikerjain apa?" maxLength={200} value={title} onChange={(e) => { setTitle(e.target.value); key.current = undefined; }} />
          <button className="btn btn-main btn-icon" aria-label={busy ? 'Mengirim' : 'Kirim'} disabled={busy || !title.trim()}>{icon('M12 19V5M6 11l6-6 6 6')}</button>
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm text-soft">Dikerjakan
        <select className="field min-h-11 w-auto py-0" value={agent} onChange={(e) => { setAgent(e.target.value as typeof agent); key.current = undefined; }}>
          <option value="">agent yang siap</option>{Object.entries(AGENT_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-soft">
        <label className="flex items-center gap-2">Project
          <input className="field min-h-11 w-40 py-0" aria-label="Project, boleh kosong" placeholder="boleh kosong" maxLength={60} pattern="[a-z0-9][a-z0-9\-]*" title="Huruf kecil, angka, dan tanda hubung" value={project} onChange={(e) => { setProject(e.target.value.trim()); if (!e.target.value.trim()) setReview(false); key.current = undefined; }} />
        </label>
        <label className={`flex min-h-11 items-center gap-2 ${project ? '' : 'opacity-60'}`} title="Agent bekerja di branch sendiri, dan perubahannya baru masuk setelah lo setujui. Project harus berupa repo git.">
          <input type="checkbox" className="size-5" disabled={!project} checked={review && !!project} onChange={(e) => { setReview(e.target.checked); key.current = undefined; }} />Review dulu sebelum masuk
        </label>
      </div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

/** Sends one more prompt into the same agent conversation. */
export function FollowUp({ task, onDone }: { task: Task; onDone: () => void }) {
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  return (
    <form className="flex flex-col gap-3" onSubmit={async (e) => { e.preventDefault(); if (text.trim() && await run(() => api(`/tasks/${task.id}/follow-up`, 'POST', { text }))) { setText(''); onDone(); } }}>
      <textarea className="field min-h-20" aria-label="Lanjutkan percakapan" placeholder="Lanjutkan dengan agent yang sama" value={text} onChange={(e) => setText(e.target.value)} />
      <div><button className="btn" disabled={busy || !text.trim()}>Kirim lanjutan</button></div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export function TaskRow({ task }: { task: Task }) {
  const s = TASK[task.status];
  return (
    <li>
      <Link href={`/tasks/${task.id}`} className="flex min-h-16 items-center justify-between gap-4 px-4 py-3 hover:bg-page">
        <span className="min-w-0"><span className="wrap-any line-clamp-2 font-semibold">{task.title}</span><span className="block text-sm text-soft">dari {task.source}, {ago(task.updated_at)}</span></span>
        <Status tone={s.tone}>{s.label}</Status>
      </Link>
    </li>
  );
}

/** A question an agent cannot answer itself. */
export function Question({ task, onDone, linked = true }: { task: Task; onDone: () => void; linked?: boolean }) {
  const [other, setOther] = useState(false);
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const send = async (answer: string) => { if (await run(() => api(`/tasks/${task.id}/respond`, 'POST', { answer }))) onDone(); };
  return (
    <article className="panel p-5">
      <p className="text-sm text-soft">{task.worker} nunggu jawaban{linked && <>, <Link className="underline underline-offset-4" href={`/tasks/${task.id}`}>lihat task</Link></>}</p>
      <p className="wrap-any mt-2 max-w-[60ch] whitespace-pre-wrap text-lg leading-snug">{task.question}</p>
      {other ? (
        <form className="mt-5 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send(text); }}>
          <textarea className="field min-h-24" aria-label="Jawaban" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-3"><button className="btn btn-main" disabled={busy || !text.trim()}>Kirim jawaban</button><button type="button" className="btn" onClick={() => setOther(false)}>Kembali</button></div>
        </form>
      ) : (
        <div className="mt-5 flex flex-wrap gap-2 md:gap-3">
          <button className="btn btn-main" disabled={busy} onClick={() => send('Lanjut')}>Lanjut</button>
          <button className="btn" disabled={busy} onClick={() => send('Jangan lanjut')}>Jangan</button>
          <button className="btn" disabled={busy} onClick={() => setOther(true)}>Jawab lain</button>
        </div>
      )}
      {error && <p role="alert" className="mt-3 font-medium">{error}</p>}
    </article>
  );
}
