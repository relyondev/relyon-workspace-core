'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { icon } from '@/components/shell-nav';
import { Confirm } from '@/components/confirm';
import { Empty, ErrorText, Load } from '@/components/ui';
import { api, download, upload, useAction, useApi, type Folder, type Machine } from '@/lib/api';
import { clock, size } from '@/lib/format';

const TEXT_MAX = 512 * 1024;
const join = (dir: string, name: string) => `${dir === '/' ? '' : dir}/${name}`;
const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
const at = (m: string, path: string, open = false) => `/files?m=${m}&path=${encodeURIComponent(path)}${open ? '&open=1' : ''}`;
const content = (m: string, path: string) => `/machines/${m}/files/content?path=${encodeURIComponent(path)}`;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function FileView({ m, path }: { m: string; path: string }) {
  const [file, setFile] = useState<{ blob: Blob; text: string | null; mtime: number }>();
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  const load = useAction();
  const act = useAction();
  const read = useCallback(async () => {
    const res = await download(content(m, path));
    const blob = await res.blob();
    let text: string | null = null;
    if (blob.size <= TEXT_MAX) try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await blob.arrayBuffer()); if (text.includes('\0')) text = null; } catch { text = null; }
    setFile({ blob, text, mtime: Number(res.headers.get('x-mtime')) }); setDraft(text ?? ''); setSaved(false);
  }, [m, path]);
  useEffect(() => { void load.run(read); }, [read]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = path.split('/').at(-1)!;
  const dirty = file?.text != null && draft !== file.text;
  useEffect(() => { if (!dirty) return; const stop = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', stop); return () => removeEventListener('beforeunload', stop); }, [dirty]);
  if (!file) return load.error ? <div className="panel p-5"><p className="font-semibold">File nggak bisa dibuka</p><p className="mt-1 text-soft">{load.error}</p></div> : <p role="status" className="p-5 text-soft">Memuat…</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {file.text !== null && <button className="btn btn-main" disabled={!dirty || act.busy} onClick={() => act.run(async () => { const r = await upload(`${content(m, path)}&mtime=${file.mtime}`, draft); setFile({ blob: new Blob([draft]), text: draft, mtime: r.mtime }); setSaved(true); })}>{act.busy ? 'Menyimpan…' : 'Simpan'}</button>}
        <button className="btn" onClick={() => save(file.blob, name)}>Download</button>
        {act.error && <button className="btn" onClick={() => act.run(read)}>Muat ulang dari server</button>}
        <p role="status" className="text-sm text-soft">{dirty ? 'Belum disimpan' : saved ? 'Tersimpan' : size(file.blob.size)}</p>
      </div>
      <ErrorText>{act.error}</ErrorText>
      {file.text !== null ? <textarea aria-label={`Isi ${name}`} spellCheck={false} autoCapitalize="none" autoCorrect="off" className="field min-h-[60dvh] whitespace-pre bg-panel! font-mono" value={draft} onChange={(e) => { setDraft(e.target.value); setSaved(false); }} /> : <Empty title="Nggak bisa ditampilkan">File ini bukan teks atau lebih dari 512 KB. Download untuk membukanya.</Empty>}
    </div>
  );
}

function FolderView({ m, path }: { m: string; path?: string }) {
  const { data, error, refresh } = useApi<Folder>(`/machines/${m}/files${path ? `?path=${encodeURIComponent(path)}` : ''}`, 15_000);
  const [picked, setPicked] = useState<string>();
  const [form, setForm] = useState<{ kind: 'folder' | 'rename'; value: string }>();
  const [hidden, setHidden] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { busy, error: failed, run } = useAction();
  const dir = data?.path ?? '/';
  const send = (files: FileList | null) => files?.length && run(async () => { try { for (const f of files) await upload(content(m, join(dir, f.name)), f); } finally { input.current!.value = ''; await refresh(); } });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = form!.value.trim();
    if (!name || name.includes('/')) return;
    if (await run(() => (form!.kind === 'folder' ? api(`/machines/${m}/files/mkdir`, 'POST', { path: join(dir, name) }) : api(`/machines/${m}/files/rename`, 'POST', { from: join(dir, picked!), to: join(dir, name) })))) { setForm(undefined); setPicked(undefined); void refresh(); }
  };
  const shown = data?.entries.filter((e) => hidden || !e.name.startsWith('.')) ?? [];
  const more = (data?.entries.length ?? 0) - shown.length;
  const entry = data?.entries.find((e) => e.name === picked);
  return (
    <Load data={data} error={error} retry={refresh}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-main" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Memproses…' : 'Upload'}</button>
          <input ref={input} type="file" multiple hidden onChange={(e) => send(e.target.files)} />
          <button className="btn btn-icon" aria-label="Folder baru" title="Folder baru" aria-expanded={form?.kind === 'folder'} onClick={() => setForm(form?.kind === 'folder' ? undefined : { kind: 'folder', value: '' })}>{icon('M3 6h6l2 2h10v11H3zM12 11v5M9.500 13.500h5')}</button>
          {(hidden || more > 0) && <button className="btn" onClick={() => setHidden(!hidden)}>{hidden ? 'Sembunyikan file titik' : `Tampilkan ${more} tersembunyi`}</button>}
        </div>
        {form && <form onSubmit={submit} className="flex gap-2"><input autoFocus aria-label={form.kind === 'folder' ? 'Nama folder' : 'Nama baru'} placeholder={form.kind === 'folder' ? 'Nama folder' : 'Nama baru'} autoCapitalize="none" className="field bg-panel!" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /><button className="btn" disabled={busy}>Simpan</button></form>}
        <ErrorText>{failed}</ErrorText>
        {shown.length ? (
          <ul className="panel divide-y divide-line">
            {shown.map((e) => (
              <li key={e.name}>
                <div className="flex items-center">
                  <Link href={at(m, join(dir, e.name), e.type === 'file')} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 py-2 hover:bg-page">
                    <svg aria-hidden viewBox="0 0 24 24" className={`size-5 shrink-0 ${e.type === 'folder' ? 'text-accent' : 'text-soft'}`} fill={e.type === 'folder' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d={e.type === 'folder' ? 'M3 6h6l2 2h10v11H3z' : 'M6 3h9l4 4v14H6zM14 3v5h5'} /></svg>
                    <span className="min-w-0"><span className="wrap-any block font-semibold">{e.name}</span><span className="block text-sm text-soft">{e.type === 'file' ? `${size(e.size)}, ` : e.type === 'link' ? 'Tautan, ' : ''}{clock(e.modified_at)}, izin {e.mode}</span></span>
                  </Link>
                  <button aria-label={`Aksi untuk ${e.name}`} aria-expanded={picked === e.name} className="grid size-14 shrink-0 place-items-center text-xl font-bold text-soft" onClick={() => { setPicked(picked === e.name ? undefined : e.name); setForm(undefined); }}>⋯</button>
                </div>
                {picked === e.name && entry && <div className="flex flex-wrap gap-2 px-4 pb-4"><button className="btn" onClick={() => setForm({ kind: 'rename', value: e.name })}>Ganti nama</button><Confirm label="Hapus" sure={e.type === 'folder' ? 'Ya, hapus folder kosong' : 'Ya, hapus permanen'} action={async () => { await api(`/machines/${m}/files?path=${encodeURIComponent(join(dir, e.name))}`, 'DELETE'); setPicked(undefined); void refresh(); }} /></div>}
              </li>
            ))}
          </ul>
        ) : <Empty title="Folder ini kosong" />}
        {data?.truncated && <p className="text-soft">Cuma 2.000 item pertama yang tampil.</p>}
      </div>
    </Load>
  );
}

function Files() {
  const params = useSearchParams();
  const router = useRouter();
  const { data, error, refresh } = useApi<{ machines: Machine[] }>('/machines', 15_000);
  const online = data?.machines.filter((x) => x.status === 'online') ?? [];
  const m = params.get('m') ?? online[0]?.id;
  const path = params.get('path') ?? undefined;
  const open = params.get('open') === '1' && path;
  const parts = path?.split('/').filter(Boolean) ?? [];
  return (
    <>
      <h1 className="mb-4 pt-2">File</h1>
      <Load data={data} error={error} retry={refresh}>
        {!m ? <div className="panel p-5"><p className="font-semibold">Belum ada machine yang terhubung</p><p className="mt-1 text-soft">Hubungkan server dulu untuk melihat filenya.</p><Link href="/machines" className="btn mt-4 inline-flex items-center">Buka Machine</Link></div> : (
          <div className="flex flex-col gap-4">
            <select aria-label="Machine" className="field bg-panel! md:max-w-xs" value={m} onChange={(e) => router.push(`/files?m=${e.target.value}`)}>{data?.machines.map((x) => <option key={x.id} value={x.id}>{x.name}{x.status === 'online' ? '' : ' (tidak terhubung)'}</option>)}</select>
            {path && <nav aria-label="Lokasi" className="wrap-any flex flex-wrap items-center gap-x-1">
              <Link className="inline-flex min-h-11 items-center px-1 font-semibold text-accent" href={at(m, '/')}>root</Link>
              {parts.map((p, i) => <span key={i} className="inline-flex items-center gap-1"><span aria-hidden className="text-soft">/</span>{i === parts.length - 1 ? <span className="px-1 font-semibold">{p}</span> : <Link className="inline-flex min-h-11 items-center px-1 font-semibold text-accent" href={at(m, `/${parts.slice(0, i + 1).join('/')}`)}>{p}</Link>}</span>)}
            </nav>}
            {!path && <p><Link className="inline-flex min-h-11 items-center font-semibold text-accent" href={at(m, '/')}>Folder home. Buka dari root</Link></p>}
            {open ? <><Link className="btn inline-flex items-center self-start" href={at(m, parent(path))}>Kembali ke folder</Link><FileView key={m + path} m={m} path={path} /></> : <FolderView key={m + path} m={m} path={path} />}
          </div>
        )}
      </Load>
    </>
  );
}

export default function FilesPage() {
  return <Suspense><Files /></Suspense>;
}
