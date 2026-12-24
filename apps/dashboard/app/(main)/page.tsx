'use client';
import Link from 'next/link';
import { DotNumber } from '@/components/dot-number';
import { RequestCard } from '@/components/secret-request';
import { Sessions } from '@/components/sessions';
import { NewTask, Question, TaskRow } from '@/components/tasks';
import { Empty, Load, Status } from '@/components/ui';
import { useApi, type Machine, type Overview, type Schedule, type SecretRequest } from '@/lib/api';
import { MACHINE, MODULE } from '@/lib/format';

const greeting = (h: number) => (h < 11 ? 'Pagi' : h < 15 ? 'Siang' : h < 18 ? 'Sore' : 'Malam');

export default function Home() {
  const { data, error, refresh } = useApi<Overview>('/overview');
  const asks = useApi<{ requests: SecretRequest[] }>('/secret-requests');
  const plans = useApi<{ schedules: Schedule[] }>('/schedules', 15_000);
  const broken = plans.data?.schedules.filter((s) => s.enabled && s.last?.status === 'failed') ?? [];
  const morning = plans.data?.schedules.find((s) => s.kind === 'summary')?.last;
  const machines = useApi<{ machines: Machine[] }>('/machines', 15_000);
  const pending = asks.data?.requests.filter((r) => r.status === 'pending') ?? [];
  const waiting = asks.data && data ? pending.length + data.blocked.length : null;
  return (
    <Load data={data} error={error} retry={refresh}>
      {data && (
        <div className="flex flex-col gap-6">
          <h1>{greeting(new Date().getHours())}, Mike</h1>
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-w-0 flex-col gap-6">
              <div className="grid grid-cols-2 gap-3 md:gap-5">
                <section className="hero"><h2 className="text-sm! font-normal! tracking-normal!">Nunggu keputusan lo</h2><DotNumber value={waiting} label="Nunggu keputusan" className="h-14 md:h-20" /></section>
                <section className="hero" data-variant="b"><h2 className="text-sm! font-normal! tracking-normal!">Task jalan</h2><DotNumber value={data.counts.running} label="Task jalan" className="h-14 md:h-20" /></section>
              </div>
              <dl className="grid grid-cols-3 gap-3 px-2">
                {([['Antre', data.counts.queued], ['Selesai', data.counts.completed], ['Gagal', data.counts.failed]] as const).map(([k, v]) => <div key={k} className="flex flex-col-reverse items-start gap-2"><dt className="tag">{k}</dt><dd><DotNumber value={v} label={k} className="h-8" /></dd></div>)}
              </dl>
              <NewTask onCreated={refresh} />
              {broken.length > 0 && <section><h2 className="mb-3">Ada masalah</h2><ul className="panel divide-y divide-line overflow-hidden">{broken.map((s) => <li key={s.id}><Link href="/schedules" className="block px-4 py-3 hover:bg-page"><span className="font-semibold">{s.name}</span><span className="wrap-any block whitespace-pre-line text-sm text-bad">{s.last!.detail || 'Task-nya gagal.'}</span></Link></li>)}</ul></section>}
              {morning && <p className="px-2 text-soft">{morning.detail}</p>}
              {asks.error && <p role="alert" className="text-bad">Permintaan secret belum bisa dimuat. {asks.error.message}</p>}
              {!!waiting && <section className="flex flex-col gap-4"><h2>Butuh lo</h2>{pending.map((r) => <RequestCard key={r.id} request={r} onDone={asks.refresh} />)}{data.blocked.map((t) => <Question key={t.id} task={t} onDone={refresh} />)}</section>}
              <section>
                <div className="mb-3 flex items-baseline justify-between gap-4"><h2>Lagi jalan</h2><Link href="/tasks" className="py-2 text-sm text-accent">Semua task</Link></div>
                {data.running.length ? <ul className="panel divide-y divide-line overflow-hidden">{data.running.map((t) => <TaskRow key={t.id} task={t} />)}</ul>
                  : <Empty title="Belum ada yang jalan">{data.counts.queued ? `${data.counts.queued} task antre menunggu worker.` : 'Kirim task di atas untuk mulai.'}</Empty>}
              </section>
            </div>
            <div className="grid min-w-0 gap-6 md:grid-cols-2 lg:grid-cols-1">
              <section><h2 className="mb-3">Machine</h2>
                <Load data={machines.data} error={machines.error} retry={machines.refresh}>
                  {machines.data?.machines.length ? <ul className="panel divide-y divide-line overflow-hidden">{machines.data.machines.map((m) => <li key={m.id}><Link href="/machines" className="flex min-h-14 items-center justify-between gap-3 px-4 hover:bg-page"><span className="min-w-0"><span className="block truncate">{m.name}</span>{m.memory && <span className="block truncate text-xs text-soft">Memori {m.memory}</span>}</span><Status tone={MACHINE[m.status].tone}>{MACHINE[m.status].label}</Status></Link></li>)}</ul> : <Empty title="Belum ada machine" />}
                </Load>
              </section>
              <section><h2 className="mb-3">Agent</h2><Sessions sessions={data.sessions} /></section>
              <section><h2 className="mb-3">Modul</h2>
                <ul className="panel divide-y divide-line overflow-hidden">{data.modules.map((m) => <li key={m.id}><Link href={`/${m.menu}`} className="flex min-h-12 items-center justify-between gap-3 px-4 hover:bg-page">{m.provider}<Status tone={MODULE[m.status].tone}>{MODULE[m.status].label}</Status></Link></li>)}</ul>
              </section>
            </div>
          </div>
        </div>
      )}
    </Load>
  );
}
