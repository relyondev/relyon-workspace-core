'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Empty, Load } from '@/components/ui';
import { useApi, type BrainFile, type BrainRoot } from '@/lib/api';
import { ago, size } from '@/lib/format';

type Entry = BrainRoot['entries'][number];
type Dir = { name: string; dirs: Dir[]; files: Entry[]; count: number };
type Pick = { root: BrainRoot['id']; path: string };
const LABEL = { projects: ['Project', 'File kerja tiap project'], library: ['Library', 'Skill, plugin, dan tool bersama'] } as const;
const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function tree(entries: Entry[]): Dir {
  const top: Dir = { name: '', dirs: [], files: [], count: 0 }; const at = new Map([['', top]]);
  const dir = (path: string): Dir => {
    const old = at.get(path); if (old) return old;
    const made: Dir = { name: base(path), dirs: [], files: [], count: 0 };
    at.set(path, made); dir(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '').dirs.push(made);
    return made;
  };
  for (const e of entries) if (e.type === 'folder') dir(e.path); else dir(e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : '').files.push(e);
  const total = (d: Dir): number => (d.count = d.files.length + d.dirs.reduce((n, x) => n + total(x), 0));
  total(top);
  return top;
}

function Branch({ dir, root, picked, pick, open }: { dir: Dir; root: BrainRoot['id']; picked?: Pick; pick: (p: Pick) => void; open: boolean }) {
  return (
    <ul>
      {dir.dirs.map((d) => <li key={d.name}><details open={open}><summary className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-page"><span aria-hidden className="text-soft [[open]>summary>&]:rotate-90">▸</span><span className="wrap-any min-w-0 flex-1 font-semibold">{d.name}</span><span className="text-sm text-soft">{d.count}</span></summary><div className="ml-3.5 border-l border-line pl-2"><Branch dir={d} root={root} picked={picked} pick={pick} open={open} /></div></details></li>)}
      {dir.files.map((f) => { const on = picked?.root === root && picked.path === f.path; return <li key={f.path}><button aria-current={on || undefined} title={`${size(f.size)}, ${ago(f.modified_at)}`} className={`wrap-any min-h-10 w-full rounded-lg px-2 py-1.5 text-left ${on ? 'bg-raised font-semibold' : 'text-soft hover:bg-page hover:text-ink'}`} onClick={() => pick({ root, path: f.path })}>{base(f.path)}</button></li>; })}
      {!dir.dirs.length && !dir.files.length && <li className="px-2 py-2 text-sm text-soft">Masih kosong</li>}
    </ul>
  );
}

function View({ file, info }: { file: Pick; info?: Entry }) {
  const { data, error, refresh } = useApi<BrainFile>(`/memory/files/content?root=${file.root}&path=${encodeURIComponent(file.path)}`, 60_000);
  const box = useRef<HTMLElement>(null);
  // Di layar sempit isinya ada di bawah daftar, jadi digulir ke sana.
  useEffect(() => { if (matchMedia('(max-width: 767px)').matches) box.current?.scrollIntoView({ block: 'start' }); }, []);
  return (
    <section ref={box} className="panel min-w-0 scroll-mt-16 p-5" aria-label={`Isi ${base(file.path)}`}>
      <h2 className="wrap-any">{base(file.path)}</h2>
      <p className="wrap-any mb-4 mt-1 text-sm text-soft"><span className="font-mono text-xs">{file.root}/{file.path}</span>{info && <span className="block">{size(info.size)}, diubah {ago(info.modified_at)}</span>}</p>
      <Load data={data} error={error} retry={refresh}>
        {data && (data.text === null ? <p className="text-soft">File ini bukan teks, jadi tidak bisa ditampilkan.</p> : <>
          {data.masked && <p className="mb-3 text-sm text-soft">Bagian yang mirip secret disamarkan.</p>}
          {data.text ? <pre className="max-h-[70dvh] overflow-auto whitespace-pre-wrap rounded-xl bg-page p-4 font-mono text-sm [overflow-wrap:anywhere]">{data.text}</pre> : <p className="text-soft">File ini kosong.</p>}
          {data.truncated && <p className="mt-3 text-sm text-soft">Cuma 256 KB pertama yang tampil.</p>}
        </>)}
      </Load>
    </section>
  );
}

export default function BrainFiles() {
  const { data, error, refresh } = useApi<{ roots: BrainRoot[] }>('/memory/files', 60_000);
  const [picked, setPicked] = useState<Pick>();
  const [q, setQ] = useState('');
  const word = q.trim().toLowerCase();
  const shown = useMemo(() => data?.roots.map((r) => ({ ...r, tree: tree(word ? r.entries.filter((e) => e.type === 'file' && e.path.toLowerCase().includes(word)) : r.entries) })) ?? [], [data, word]);
  return (
    <>
      <h1>Brain Files</h1>
      <p className="mb-5 mt-2 max-w-prose text-soft">Isi folder kerja agent di server, hanya untuk dibaca. File rahasia seperti .env tidak ditampilkan, dan folder lain tidak bisa dibuka dari sini.</p>
      <Load data={data} error={error} retry={refresh}>
        <div className="grid items-start gap-5 md:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            <input className="field" aria-label="Cari nama file" placeholder="Cari nama file" value={q} onChange={(e) => setQ(e.target.value)} />
            {shown.map((r) => (
              <section key={r.id} className="panel p-3" aria-label={LABEL[r.id][0]}>
                <div className="px-2 pb-2 pt-1"><h2>{LABEL[r.id][0]}</h2><p className="text-sm text-soft">{LABEL[r.id][1]}, {r.tree.count} file{r.hidden > 0 && `, ${r.hidden} disembunyikan`}</p></div>
                {!r.available ? <p className="px-2 pb-2 text-sm text-soft">Foldernya tidak ada di server.</p> : word && !r.tree.count ? <p className="px-2 pb-2 text-sm text-soft">Tidak ada yang cocok.</p> : <Branch key={word ? 'cari' : 'semua'} dir={r.tree} root={r.id} picked={picked} pick={setPicked} open={!!word} />}
                {r.truncated && <p className="px-2 pt-2 text-sm text-soft">Cuma 5.000 item pertama yang tampil.</p>}
              </section>
            ))}
          </div>
          {picked ? <View key={picked.root + picked.path} file={picked} info={data?.roots.find((r) => r.id === picked.root)?.entries.find((e) => e.path === picked.path)} /> : <Empty title="Pilih file">Isinya tampil di sini.</Empty>}
        </div>
      </Load>
    </>
  );
}
