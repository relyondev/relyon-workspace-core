'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Confirm } from '@/components/confirm';
import { AGENT_NAMES } from '@/components/tasks';
import { AddButton, Empty, ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type Schedule, type ScheduleRun } from '@/lib/api';
import { RUN, clock } from '@/lib/format';

const DAYS: [string, string][] = [['*', 'Tiap hari'], ['1-5', 'Senin sampai Jumat'], ['1', 'Senin'], ['2', 'Selasa'], ['3', 'Rabu'], ['4', 'Kamis'], ['5', 'Jumat'], ['6', 'Sabtu'], ['0', 'Minggu']];
function readable(cron: string): string {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(cron); const day = m && DAYS.find(([v]) => v === m[3])?.[1];
  if (m && day) return `${day}, ${m[2]!.padStart(2, '0')}.${m[1]!.padStart(2, '0')}`;
  const every = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
  return every ? `Tiap ${every[1]} menit` : cron;
}

function Form({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ name: '', title: '', body: '', time: '08:00', day: '*', agent: '', cron: '' });
  const [custom, setCustom] = useState(false);
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const [h, m] = f.time.split(':').map(Number);
    if (await run(() => api('/schedules', 'POST', { name: f.name, title: f.title, body: f.body || undefined, agent: f.agent || undefined, cron: custom ? f.cron : `${m} ${h} * * ${f.day}` }))) onDone();
  };
  return (
    <form onSubmit={submit} className="panel mb-6 flex flex-col gap-4 p-5">
      <label className="font-semibold">Nama<input className="field mt-1 font-normal" required minLength={2} maxLength={60} autoFocus value={f.name} onChange={set('name')} /></label>
      <label className="font-semibold">Yang dikerjakan<input className="field mt-1 font-normal" required maxLength={200} placeholder="Cek issue baru di repo note-app" value={f.title} onChange={set('title')} /></label>
      <label className="font-semibold">Detail <span className="font-normal text-soft">boleh kosong</span><textarea className="field mt-1 min-h-24 font-normal" value={f.body} onChange={set('body')} /></label>
      {custom ? <label className="font-semibold">Format cron, WIB<input className="field mt-1 font-mono font-normal" required placeholder="0 7 * * 1-5" value={f.cron} onChange={set('cron')} /></label>
        : <div className="grid gap-4 sm:grid-cols-2"><label className="font-semibold">Hari<select className="field mt-1 font-normal" value={f.day} onChange={set('day')}>{DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label><label className="font-semibold">Jam, WIB<input type="time" className="field mt-1 font-normal" required value={f.time} onChange={set('time')} /></label></div>}
      <button type="button" className="self-start py-2 text-sm text-accent underline underline-offset-4" onClick={() => setCustom(!custom)}>{custom ? 'Pilih hari dan jam' : 'Pakai format cron'}</button>
      <label className="font-semibold">Agent<select className="field mt-1 font-normal" value={f.agent} onChange={set('agent')}><option value="">Agent yang siap</option>{Object.entries(AGENT_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <ErrorText>{error}</ErrorText>
      <div><button className="btn btn-main" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan jadwal'}</button></div>
    </form>
  );
}
function History({ id }: { id: string }) {
  const { data, error, refresh } = useApi<{ runs: ScheduleRun[] }>(`/schedules/${id}/runs`, 10_000);
  return <Load data={data} error={error} retry={refresh}>{data?.runs.length ? <ul className="mt-4 divide-y divide-line border-t border-line">{data.runs.map((r) => <li key={r.id} className="py-3"><div className="flex items-center justify-between gap-3 text-sm"><span>{clock(r.started_at)}{r.trigger !== 'jadwal' && <span className="text-soft">, {r.trigger}</span>}</span><Status tone={RUN[r.status].tone}>{RUN[r.status].label}</Status></div>{r.detail && <p className="wrap-any mt-1 whitespace-pre-line text-sm text-soft">{r.detail}</p>}{r.task_id && <Link className="text-sm text-accent underline underline-offset-4" href={`/tasks/${r.task_id}`}>Lihat task</Link>}</li>)}</ul> : <p className="mt-4 text-sm text-soft">Belum pernah jalan.</p>}</Load>;
}
function Item({ s, onDone }: { s: Schedule; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const act = async (fn: () => Promise<unknown>) => { if (await run(fn)) onDone(); };
  return (
    <li className="panel p-4">
      <div className="flex items-start justify-between gap-4"><div className="min-w-0"><h2 className="wrap-any text-base!">{s.name}</h2><p className="text-sm text-soft">{readable(s.cron)}{s.enabled && s.next_at ? `. Berikutnya ${clock(s.next_at)}` : '. Dijeda'}</p></div>{s.last && <Status tone={RUN[s.last.status].tone}>{RUN[s.last.status].label}</Status>}</div>
      {s.last?.detail && <p className="wrap-any mt-2 whitespace-pre-line text-sm">{s.last.detail}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn" disabled={busy} onClick={() => act(() => api(`/schedules/${s.id}/run`, 'POST'))}>Jalankan sekarang</button>
        <button className="btn" disabled={busy} onClick={() => act(() => api(`/schedules/${s.id}`, 'PATCH', { enabled: !s.enabled }))}>{s.enabled ? 'Jeda' : 'Lanjutkan'}</button>
        <button className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>Riwayat</button>
        {s.kind === 'agent' && <Confirm label="Hapus" sure="Hapus jadwal ini" action={async () => { await api(`/schedules/${s.id}`, 'DELETE'); onDone(); }} />}
      </div>
      <ErrorText>{error}</ErrorText>{open && <History id={s.id} />}
    </li>
  );
}
export default function Schedules() {
  const { data, error, refresh } = useApi<{ schedules: Schedule[] }>('/schedules');
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="mb-5 flex items-center justify-between gap-4"><h1>Jadwal</h1><AddButton label="Tambah jadwal" open={adding} onClick={() => setAdding(!adding)} /></div>
      {adding && <Form onDone={() => { setAdding(false); void refresh(); }} />}
      <Load data={data} error={error} retry={refresh}>{data?.schedules.length ? <ul className="flex flex-col gap-3">{data.schedules.map((s) => <Item key={s.id} s={s} onDone={refresh} />)}</ul> : <Empty title="Belum ada jadwal" />}</Load>
    </>
  );
}
