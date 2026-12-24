'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Confirm } from './confirm';
import { ErrorText, Load, Status } from './ui';
import { api, useAction, useApi, type NoteAccess, type NotePageText } from '@/lib/api';

function Preview({ id }: { id: string }) {
  const { data, error, refresh } = useApi<NotePageText>(`/note/pages/${id}`, 60_000);
  return (
    <div className="px-4 pb-4"><Load data={data} error={error} retry={refresh}>
      {data && <>
        {data.masked && <p className="mb-2 text-sm text-soft">Bagian yang mirip secret disamarkan.</p>}
        <pre className="max-h-[50dvh] overflow-auto whitespace-pre-wrap rounded-xl bg-page p-4 font-mono text-sm [overflow-wrap:anywhere]">{data.text.trim() || 'Halaman ini kosong.'}</pre>
        {data.truncated && <p className="mt-2 text-sm text-soft">Halaman ini panjang, jadi agent cuma dapat bagian awalnya.</p>}
      </>}
    </Load></div>
  );
}

function Form({ done }: { done: () => void }) {
  const [link, setLink] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: React.FormEvent) => { e.preventDefault(); if (await run(() => api('/note/access', 'PUT', { link }))) { setLink(''); done(); } };
  return (
    <form onSubmit={submit} className="mt-2">
      <div className="flex flex-wrap gap-2"><input className="field min-w-0 flex-1 basis-64" aria-label="Alamat halaman Untuk Agent" placeholder="Tempel alamat halaman" autoCapitalize="none" value={link} onChange={(e) => setLink(e.target.value)} /><button className="btn btn-main" disabled={busy || !link.trim()}>{busy ? 'Mengecek…' : 'Buka untuk agent'}</button></div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export function NoteAccessPanel() {
  const { data, error, refresh } = useApi<NoteAccess>('/note/access', 60_000);
  const [open, setOpen] = useState<string>();
  const [change, setChange] = useState(false);
  const done = () => { setChange(false); void refresh(); };
  return (
    <section className="mt-8">
      <h2>Halaman untuk agent</h2>
      <p className="mb-3 mt-1 max-w-prose text-soft">Agent hanya bisa membaca halaman yang lo tautkan langsung di satu halaman induk. Halaman lain tertutup, dan agent tidak bisa mengubah apa pun.</p>
      <Load data={data} error={error} retry={refresh}>
        {data && (!data.url ? <div className="panel p-5"><p>Alamat Note belum diisi di server.</p></div> : !data.root_url ? (
          <div className="panel p-5">
            <p className="font-semibold">Belum ada halaman yang dibuka</p>
            <ol className="mt-3 flex max-w-prose list-decimal flex-col gap-3 pl-5">
              <li>Di panel admin Note, nyalakan fitur AI. Akses baca Note ikut saklar itu.</li>
              <li>Di pengaturan workspace Note, bagian Integrations, buat token MCP yang hanya baca.</li>
              <li>{data.token ? 'Token sudah tersimpan di Secrets.' : <>Simpan token itu di <Link className="text-accent underline underline-offset-4" href="/secrets">Secrets</Link>: project <b>integrasi</b>, nama <b>NOTE_TOKEN</b>, jenis Token.</>}</li>
              <li>Buat halaman &quot;Untuk Agent&quot;, lalu tautkan halaman yang boleh dibaca dengan mengetik @ dan judulnya. Tautan berbentuk kartu tidak terbaca.</li>
              <li>Tempel alamat halaman &quot;Untuk Agent&quot; di sini.<Form done={done} /></li>
            </ol>
          </div>
        ) : (
          <div className="panel">
            <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-3"><Status tone={data.ok ? 'good' : 'bad'}>{data.ok ? `${data.pages.length} halaman terbuka` : 'Tidak terbaca'}</Status>
              <div className="flex flex-wrap gap-2"><a className="btn inline-flex items-center" href={data.root_url} target="_blank" rel="noreferrer">Buka halaman induk</a><button className="btn" aria-expanded={change} onClick={() => setChange(!change)}>Ganti halaman</button><Confirm label="Tutup akses" sure="Ya, tutup untuk agent" action={async () => { await api('/note/access', 'DELETE'); done(); }} /></div></div>
            {change && <div className="px-5 pb-3"><Form done={done} /></div>}
            {data.message && <p className="px-5 pb-5">{data.message}</p>}
            {data.ok && (data.pages.length ? <ul className="divide-y divide-line border-t border-line">{data.pages.map((p) => <li key={p.id}><button aria-expanded={open === p.id} className="wrap-any min-h-12 w-full px-5 py-2 text-left font-semibold hover:bg-page" onClick={() => setOpen(open === p.id ? undefined : p.id)}>{p.title}</button>{open === p.id && <Preview id={p.id} />}</li>)}</ul> : <p className="px-5 pb-5 text-soft">Halaman induknya terbaca, tapi belum menautkan halaman lain. Ketik @ dan judul halaman di sana.</p>)}
          </div>
        ))}
      </Load>
    </section>
  );
}
