'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { AGENT_NAMES } from '@/components/tasks';
import { Empty, ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type Chat } from '@/lib/api';
import { TASK, ago } from '@/lib/format';

type Agent = keyof typeof AGENT_NAMES;
const AGENTS = Object.keys(AGENT_NAMES) as Agent[];

function Composer({ onSent }: { onSent: () => void }) {
  const [text, setText] = useState('');
  const [agents, setAgents] = useState<Agent[]>(AGENTS);
  const [project, setProject] = useState('');
  const { busy, error, run } = useAction();
  // Kunci bertahan saat pengiriman gagal, jadi menekan lagi tidak membuat percakapan ganda.
  const key = useRef<string>(undefined);
  const edit = (fn: () => void) => { key.current = undefined; fn(); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    key.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    if (await run(() => api('/chats', 'POST', { text, agents, project: project || undefined }, { 'idempotency-key': key.current! }))) { edit(() => setText('')); onSent(); }
  };
  return (
    <form onSubmit={submit} className="panel mb-6 flex flex-col gap-4 p-5">
      <textarea className="field min-h-24" aria-label="Pesan" placeholder="Tulis pesan untuk agent" required maxLength={20000} value={text} onChange={(e) => edit(() => setText(e.target.value))} />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div role="group" aria-label="Kirim ke" className="flex flex-wrap gap-2">{AGENTS.map((a) => <button key={a} type="button" className={`btn ${agents.includes(a) ? 'btn-main' : ''}`} aria-pressed={agents.includes(a)} onClick={() => edit(() => setAgents(agents.includes(a) ? agents.filter((x) => x !== a) : AGENTS.filter((x) => x === a || agents.includes(x))))}>{AGENT_NAMES[a]}</button>)}</div>
        <label className="flex items-center gap-2 text-sm text-soft">Project<input className="field w-40" placeholder="boleh kosong" maxLength={60} pattern="[a-z0-9][a-z0-9\-]*" title="Huruf kecil, angka, dan tanda hubung" value={project} onChange={(e) => edit(() => setProject(e.target.value.trim()))} /></label>
      </div>
      <ErrorText>{error}</ErrorText>
      <div><button className="btn btn-main" disabled={busy || !text.trim() || !agents.length}>{busy ? 'Mengirim…' : agents.length > 1 ? `Kirim ke ${agents.length} agent` : 'Kirim'}</button></div>
    </form>
  );
}

export default function Chats() {
  const [agent, setAgent] = useState<Agent | ''>('');
  const { data, error, refresh } = useApi<{ chats: Chat[] }>(`/chats${agent ? `?agent=${agent}` : ''}`);
  // Pesan yang dikirim bersamaan ditampilkan dalam satu kartu, satu baris per agent.
  const groups = new Map<string, Chat[]>();
  for (const c of data?.chats ?? []) { const k = c.group_id ?? c.id; groups.set(k, [...(groups.get(k) ?? []), c]); }
  return (
    <>
      <h1 className="mb-5">Percakapan</h1>
      <Composer onSent={() => { setAgent(''); void refresh(); }} />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Saring menurut agent">{(['', ...AGENTS] as const).map((a) => <button key={a} className={`btn ${agent === a ? 'btn-main' : ''}`} aria-pressed={agent === a} onClick={() => setAgent(a)}>{a ? AGENT_NAMES[a] : 'Semua'}</button>)}</div>
      <Load data={data} error={error} retry={refresh}>
        {groups.size ? <ul className="flex flex-col gap-3">{[...groups].map(([k, chats]) => (
          <li key={k} className="panel overflow-hidden">
            <h2 className="wrap-any px-4 pt-4 text-base!">{chats[0]!.title}</h2>
            <ul className="divide-y divide-line">{chats.map((c) => (
              <li key={c.id}><Link href={`/chats/${c.id}`} className="flex min-h-16 items-center justify-between gap-4 px-4 py-3 hover:bg-raised">
                <span className="min-w-0"><span className="text-sm text-soft">{c.agent ? AGENT_NAMES[c.agent] : 'Agent yang siap'}, {c.messages} pesan, {ago(c.last_at)}</span><span className="wrap-any line-clamp-2">{c.last_role === 'user' && <span className="text-soft">Lo: </span>}{c.last_text}</span></span>
                <Status tone={TASK[c.status].tone}>{TASK[c.status].label}</Status>
              </Link></li>))}</ul>
          </li>))}</ul> : <Empty title="Belum ada percakapan" />}
      </Load>
    </>
  );
}
