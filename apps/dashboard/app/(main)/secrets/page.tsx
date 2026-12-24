'use client';
import { useEffect, useState } from 'react';
import { Confirm } from '@/components/confirm';
import { RequestCard } from '@/components/secret-request';
import { AddButton, Empty, ErrorText, Load } from '@/components/ui';
import { api, useAction, useApi, type Secret, type SecretKind, type SecretRequest } from '@/lib/api';
import { KIND, REQUEST, ago } from '@/lib/format';

function AddSecret({ onDone }: { onDone: () => void }) {
  const blank = { project: '', name: '', kind: 'api_key' as SecretKind, value: '', note: '' };
  const [f, setF] = useState(blank);
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => { e.preventDefault(); if (await run(() => api('/secrets', 'POST', f))) { setF({ ...blank, project: f.project }); onDone(); } };
  const text = { autoCapitalize: 'none', autoCorrect: 'off', autoComplete: 'off', spellCheck: false } as const;
  return (
    <form onSubmit={submit} className="panel grid gap-4 p-5 md:grid-cols-2">
      <label className="font-semibold">Project<input className="field mt-1 font-normal" placeholder="madu-elpia" required pattern="[a-z0-9][a-z0-9\-]*" title="Huruf kecil, angka, dan tanda hubung" {...text} value={f.project} onChange={set('project')} /></label>
      <label className="font-semibold">Nama<input className="field mt-1 font-normal" placeholder="OPENAI_API_KEY" required pattern="[A-Za-z_][A-Za-z0-9_.\-]*" title="Diawali huruf, tanpa spasi" {...text} value={f.name} onChange={set('name')} /></label>
      <label className="font-semibold">Jenis<select className="field mt-1 font-normal" value={f.kind} onChange={set('kind')}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="font-semibold">Catatan <span className="font-normal text-soft">boleh kosong</span><input className="field mt-1 font-normal" maxLength={500} value={f.note} onChange={set('note')} /></label>
      <label className="font-semibold md:col-span-2">Nilai<textarea className="field mt-1 min-h-24 font-mono text-base font-normal" required {...text} value={f.value} onChange={set('value')} />{f.kind === 'ssh_key' && <span className="text-sm font-normal text-soft">Tempel private key tanpa passphrase, termasuk baris BEGIN dan END.</span>}</label>
      <div className="flex flex-wrap items-center gap-4 md:col-span-2"><button className="btn btn-main" disabled={busy}>Simpan secret</button><ErrorText>{error}</ErrorText></div>
    </form>
  );
}

function SecretRow({ secret: s, onDone }: { secret: Secret; onDone: () => void }) {
  const [value, setValue] = useState<string>();
  const [edit, setEdit] = useState<string>();
  const { busy, error, run } = useAction();
  useEffect(() => { if (value === undefined) return; const t = setTimeout(() => setValue(undefined), 30_000); return () => clearTimeout(t); }, [value]);
  const reveal = () => api<{ value: string }>(`/secrets/${s.id}/reveal`, 'POST').then((r) => r.value);
  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className="wrap-any font-semibold">{s.name}</p><p className="wrap-any text-sm text-soft">{KIND[s.kind]}, versi {s.version}, {s.updated_by} {ago(s.updated_at)}{s.note && `. ${s.note}`}</p></div>
        <div className="flex flex-wrap gap-2">
          <button className="btn" disabled={busy} onClick={() => (value === undefined ? run(async () => setValue(await reveal())) : setValue(undefined))}>{value === undefined ? 'Lihat' : 'Tutup'}</button>
          <button className="btn" onClick={() => setEdit(edit === undefined ? '' : undefined)}>Ganti</button>
          <Confirm label="Hapus" sure="Ya, hapus" action={async () => { await api(`/secrets/${s.id}`, 'DELETE'); onDone(); }} />
        </div>
      </div>
      {value !== undefined && <div className="mt-3"><pre className="wrap-any max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-page p-3 text-sm">{value}</pre><p className="mt-1 text-sm text-soft">Tertutup sendiri dalam 30 detik.</p></div>}
      {edit !== undefined && <form className="mt-3 flex flex-col items-start gap-3" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/secrets/${s.id}`, 'PUT', { value: edit }))) { setEdit(undefined); setValue(undefined); onDone(); } }}><textarea aria-label={`Nilai baru ${s.name}`} required autoFocus spellCheck={false} className="field min-h-24 font-mono" value={edit} onChange={(e) => setEdit(e.target.value)} /><button className="btn btn-main" disabled={busy}>Simpan nilai baru</button></form>}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

export default function Secrets() {
  const list = useApi<{ secrets: Secret[] }>('/secrets', 10_000);
  const asks = useApi<{ requests: SecretRequest[] }>('/secret-requests');
  const [adding, setAdding] = useState(false);
  const all = list.data?.secrets ?? [];
  const pending = asks.data?.requests.filter((r) => r.status === 'pending') ?? [];
  const past = asks.data?.requests.filter((r) => r.status !== 'pending') ?? [];
  const done = () => { void list.refresh(); void asks.refresh(); };
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-center justify-between gap-4 pt-2"><h1>Secrets</h1><AddButton label="Tambah secret" open={adding} onClick={() => setAdding(!adding)} /></header>
      {pending.map((r) => <RequestCard key={r.id} request={r} onDone={done} />)}
      {adding && <AddSecret onDone={() => { setAdding(false); done(); }} />}
      <Load data={list.data} error={list.error} retry={list.refresh}>
        {all.length ? [...new Set(all.map((s) => s.project))].map((p) => <section key={p}><h2 className="mb-3">{p}</h2><ul className="panel divide-y divide-line">{all.filter((s) => s.project === p).map((s) => <SecretRow key={s.id} secret={s} onDone={done} />)}</ul></section>)
          : <Empty title="Belum ada secret">Simpan API key, env, atau SSH key di sini. Agent cuma bisa memakainya setelah lo izinkan.</Empty>}
      </Load>
      {past.length > 0 && <section><h2 className="mb-3">Permintaan agent</h2><ul className="panel divide-y divide-line">{past.map((r) => <li key={r.id} className="flex items-start justify-between gap-4 px-4 py-3"><div className="min-w-0"><p className="wrap-any"><span className="font-semibold">{r.client}</span> {r.action === 'read' ? 'pakai' : 'simpan'} {r.project}: {r.names.join(', ')}</p><p className="text-sm text-soft">{ago(r.created_at)}</p></div><span className="shrink-0 text-sm font-semibold">{REQUEST[r.status]}</span></li>)}</ul></section>}
    </div>
  );
}
