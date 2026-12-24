'use client';
import Link from 'next/link';
import { useState } from 'react';
import { BANK, FactCard } from '@/components/fact';
import { AGENT_NAMES } from '@/components/tasks';
import { Empty, ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type Drift } from '@/lib/api';

type Pair = Drift['pairs'][number];
const PATH = `/memory/banks/${BANK}/drift`;
const VIEWS = [['open', 'Perlu dicek'], ['conflict', 'Bertentangan'], ['ok', 'Aman']] as const;
const stateOf = (p: Pair) => p.verdict?.verdict ?? 'open';
const who = (by: string) => (by === 'mike' ? 'lo' : (AGENT_NAMES[by as keyof typeof AGENT_NAMES] ?? 'agent'));

export default function DriftPage() {
  const { data, error, refresh } = useApi<Drift>(PATH, 8000);
  const [view, setView] = useState<'open' | 'conflict' | 'ok'>();
  const { busy, error: failed, run } = useAction();
  const act = async (fn: () => Promise<unknown>) => { if (await run(fn)) void refresh(); };
  const count = (v: string) => data?.pairs.filter((p) => stateOf(p) === v).length ?? 0;
  const shown = view ?? (count('conflict') ? 'conflict' : 'open');
  const pairs = data?.pairs.filter((p) => stateOf(p) === shown) ?? [];
  const running = data?.check && ['queued', 'running', 'blocked'].includes(data.check.status);
  const judgeable = data?.pairs.filter((p) => !p.verdict && !p.private).length ?? 0;
  return (
    <>
      <h1>Drift</h1>
      <p className="mb-5 mt-2 max-w-prose text-soft">Pasangan catatan dari dokumen berbeda yang membahas hal yang sama tapi isinya mungkin bertentangan. Memory tidak diubah dari sini.</p>
      <Load data={data} error={error} retry={refresh}>
        {data && <>
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <button className="btn btn-main" disabled={busy || !!running || !judgeable} onClick={() => act(() => api(`${PATH}/judge`, 'POST'))}>{running ? 'Agent sedang menilai…' : judgeable ? `Minta agent menilai ${Math.min(judgeable, 20)} pasangan` : 'Tidak ada yang bisa dinilai agent'}</button>
            {data.check && <Link className="text-sm text-accent underline underline-offset-4" href={`/chats/${data.check.task_id}`}>Lihat penilaiannya</Link>}
          </div>
          <ErrorText>{failed}</ErrorText>
          <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Saring">{VIEWS.map(([v, l]) => <button key={v} className={`btn ${shown === v ? 'btn-main' : ''}`} aria-pressed={shown === v} onClick={() => setView(v)}>{l} <span className="opacity-70">{count(v)}</span></button>)}</div>
          {pairs.length ? <ul className="flex flex-col gap-4">{pairs.map((p) => (
            <li key={p.key} className="panel p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="wrap-any font-semibold">{p.verdict?.reason || p.reason}</p><Status tone={stateOf(p) === 'conflict' ? 'bad' : stateOf(p) === 'ok' ? 'good' : 'ask'}>{stateOf(p) === 'open' ? 'Mungkin bertentangan' : `${stateOf(p) === 'ok' ? 'Aman' : 'Bertentangan'}, menurut ${who(p.verdict!.by)}`}</Status></div>
              <div className="grid gap-4 md:grid-cols-2"><div className="rounded-xl bg-raised p-4"><FactCard fact={p.a} /></div><div className="rounded-xl bg-raised p-4"><FactCard fact={p.b} /></div></div>
              {p.private && !p.verdict && <p className="mt-3 text-sm text-soft">Catatan privat, jadi tidak dikirim ke agent. Putuskan sendiri.</p>}
              <div className="mt-4 flex flex-wrap gap-2">{(['conflict', 'ok'] as const).filter((v) => v !== stateOf(p)).map((v) => <button key={v} className="btn" disabled={busy} onClick={() => act(() => api(`${PATH}/verdict`, 'POST', { key: p.key, verdict: v }))}>{v === 'conflict' ? 'Memang bertentangan' : 'Bukan pertentangan'}</button>)}</div>
            </li>))}</ul> : <Empty title={shown === 'conflict' ? 'Tidak ada pertentangan yang terbukti' : shown === 'ok' ? 'Belum ada yang dinyatakan aman' : 'Tidak ada yang perlu dicek'} />}
        </>}
      </Load>
    </>
  );
}
