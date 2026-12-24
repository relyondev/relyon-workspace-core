'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Confirm } from '@/components/confirm';
import { AddButton, Empty, ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type Machine, type Secret } from '@/lib/api';
import { MACHINE, ago } from '@/lib/format';

function AddMachine({ onDone }: { onDone: () => void }) {
  const secrets = useApi<{ secrets: Secret[] }>('/secrets', 10_000);
  const keys = secrets.data?.secrets.filter((s) => s.kind === 'ssh_key' || s.kind === 'password') ?? [];
  const [f, setF] = useState({ name: '', host: '', port: '22', username: '', secret_id: '' });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  if (secrets.data && !keys.length) return <div className="panel p-5"><p className="font-semibold">Simpan kunci SSH dulu</p><p className="mt-1 text-soft">Machine butuh secret berjenis SSH key atau password.</p><Link className="btn mt-4 inline-flex items-center" href="/secrets">Buka Secrets</Link></div>;
  const text = { autoCapitalize: 'none', autoCorrect: 'off', autoComplete: 'off', required: true } as const;
  return (
    <form className="panel grid gap-4 p-5 md:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api('/machines', 'POST', { ...f, port: Number(f.port) }))) onDone(); }}>
      <label className="font-semibold">Nama<input className="field mt-1 font-normal" placeholder="Hostinger" required value={f.name} onChange={set('name')} /></label>
      <label className="font-semibold">Host<input className="field mt-1 font-normal" placeholder="IP atau hostname" {...text} value={f.host} onChange={set('host')} /></label>
      <label className="font-semibold">User<input className="field mt-1 font-normal" placeholder="agent" {...text} value={f.username} onChange={set('username')} /></label>
      <label className="font-semibold">Port<input className="field mt-1 font-normal" type="number" min={1} max={65535} required value={f.port} onChange={set('port')} /></label>
      <label className="font-semibold md:col-span-2">Kunci dari Secrets<select className="field mt-1 font-normal" required value={f.secret_id} onChange={set('secret_id')}><option value="">Pilih kunci</option>{keys.map((s) => <option key={s.id} value={s.id}>{s.project}/{s.name}</option>)}</select></label>
      <div className="flex flex-wrap items-center gap-4 md:col-span-2"><button className="btn btn-main" disabled={busy}>{busy ? 'Menghubungi host…' : 'Simpan'}</button><ErrorText>{error ?? secrets.error?.message}</ErrorText></div>
    </form>
  );
}

function MachineCard({ machine: m, onDone }: { machine: Machine; onDone: () => void }) {
  const { busy, error, run } = useAction();
  const act = async (fn: () => Promise<unknown>) => { if (await run(fn)) onDone(); };
  const facts = [['Memori', m.memory], ['Disk', m.disk], ['Hidup', m.uptime]].filter(([, v]) => v);
  return (
    <article className="panel p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2>{m.name}</h2><Status tone={MACHINE[m.status].tone}>{MACHINE[m.status].label}</Status></div>
      <p className="wrap-any mt-1 text-soft">{m.username}@{m.host}, port {m.port}</p>
      {m.status === 'untrusted' ? (
        <div className="mt-4 rounded-lg border border-warn p-4">
          <p className="font-semibold">{m.message}</p>
          <p className="mt-1">{m.fingerprint ? 'Kalau lo nggak baru install ulang server ini, jangan lanjut.' : 'Cocokkan dengan fingerprint di server sebelum percaya.'} Kunci SSH belum dikirim.</p>
          <code className="mt-3 block break-all text-sm">{m.seen_fingerprint}</code>
          <button className="btn btn-main mt-4" disabled={busy} onClick={() => act(() => api(`/machines/${m.id}/trust`, 'POST', { fingerprint: m.seen_fingerprint }))}>Percaya dan hubungkan</button>
        </div>
      ) : m.message && <p className="mt-3">{m.message}.</p>}
      {facts.length > 0 && <dl className="mt-4 grid gap-x-8 gap-y-2 sm:grid-cols-3">{facts.map(([k, v]) => <div key={k}><dt className="text-sm text-soft">{k}</dt><dd className="font-semibold">{v}</dd></div>)}</dl>}
      {m.status === 'online' && <div className="mt-4"><p className="text-sm text-soft">Yang lagi login SSH</p>{m.logins.length ? <ul className="wrap-any mt-1 font-mono text-sm">{m.logins.map((l) => <li key={l}>{l}</li>)}</ul> : <p>Nggak ada sesi terminal lain.</p>}</div>}
      <div className="mt-5 flex flex-wrap gap-2">
        {m.status === 'online' && <Link className="btn btn-main inline-flex items-center" href={`/files?m=${m.id}`}>Buka file</Link>}
        <button className="btn" disabled={busy} onClick={() => act(() => api(`/machines/${m.id}/check`, 'POST'))}>{busy ? 'Mengecek…' : 'Cek ulang'}</button>
        <Confirm label="Lepas" sure="Ya, lepas" action={async () => { await api(`/machines/${m.id}`, 'DELETE'); onDone(); }} />
      </div>
      <ErrorText>{error}</ErrorText>
      {m.checked_at && <p className="mt-3 text-sm text-soft">Dicek {ago(m.checked_at)}, kunci {m.secret_name}</p>}
    </article>
  );
}

export default function Machines() {
  const { data, error, refresh } = useApi<{ machines: Machine[] }>('/machines', 10_000);
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-4 pt-2"><h1>Machine</h1><AddButton label="Tambah machine" open={adding} onClick={() => setAdding(!adding)} /></header>
      {adding && <AddMachine onDone={() => { setAdding(false); void refresh(); }} />}
      <Load data={data} error={error} retry={refresh}>
        {data?.machines.length ? <div className="grid items-start gap-4 lg:grid-cols-2">{data.machines.map((m) => <MachineCard key={m.id} machine={m} onDone={refresh} />)}</div> : <Empty title="Belum ada machine">Tambah VPS atau PC yang bisa diakses lewat SSH.</Empty>}
      </Load>
    </div>
  );
}
