'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Confirm } from '@/components/confirm';
import { TerminalPane } from '@/components/terminal';
import { AddButton, Empty, ErrorText, Load } from '@/components/ui';
import { api, useAction, useApi, type Container, type Machine, type Terminal } from '@/lib/api';

function Picker({ onPick }: { onPick: (t: Terminal) => void }) {
  const machines = useApi<{ machines: Machine[] }>('/machines', 15_000);
  const online = machines.data?.machines.filter((m) => m.status === 'online') ?? [];
  const [picked, setPicked] = useState<string>();
  const m = online.find((x) => x.id === picked) ?? online[0];
  const [list, setList] = useState<{ id: string; items: Container[] }>();
  const load = useAction();
  const add = useAction();
  const id = m?.id;
  useEffect(() => { if (!id) return; let on = true; void load.run(async () => { const r = await api<{ containers: Container[] }>(`/machines/${id}/containers`); if (on) setList({ id, items: r.containers }); }); return () => { on = false; }; }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = (name: string, container?: string) => add.run(async () => onPick(await api<Terminal>('/terminals', 'POST', { name, machine_id: id, container })));
  return (
    <Load data={machines.data} error={machines.error} retry={machines.refresh}>
      {!m ? <div className="panel p-5"><p className="font-semibold">Belum ada machine yang terhubung</p><Link href="/machines" className="btn mt-4 inline-flex items-center">Buka Machine</Link></div> : (
        <div className="panel p-5">
          <h2>Buka shell di mana?</h2>
          {online.length > 1 && <select aria-label="Machine" className="field mt-3 md:max-w-xs" value={m.id} onChange={(e) => setPicked(e.target.value)}>{online.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
          <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
            <li><button className="flex min-h-14 w-full items-center px-4 text-left font-semibold hover:bg-page" disabled={add.busy} onClick={() => open(m.name)}>Server {m.name}</button></li>
            {list?.id === m.id && list.items.map((c) => <li key={c.name}><button className="block min-h-14 w-full px-4 py-2 text-left hover:bg-page" disabled={add.busy} onClick={() => open(c.name, c.name)}><span className="wrap-any block font-semibold">{c.name}</span><span className="wrap-any block text-sm text-soft">Container, {c.image}, {c.status}</span></button></li>)}
          </ul>
          {load.busy && <p role="status" className="mt-3 text-soft">Mencari container…</p>}
          <ErrorText>{add.error ?? (load.error && `Daftar container belum tersedia. ${load.error}`)}</ErrorText>
        </div>
      )}
    </Load>
  );
}

export default function Terminals() {
  const { data, error, refresh } = useApi<{ terminals: Terminal[] }>('/terminals', 10_000);
  const all = data?.terminals ?? [];
  const [active, setActive] = useState<string>();
  const [opened, setOpened] = useState<string[]>([]);
  const [grid, setGrid] = useState(false);
  const now = active === 'new' || all.some((t) => t.id === active) ? active : (all[0]?.id ?? 'new');
  useEffect(() => { if (data && now && now !== 'new') setOpened((o) => (o.includes(now) ? o : [...o, now])); }, [data, now]);
  const live = all.filter((t) => opened.includes(t.id));
  const side = grid && live.length > 1 && now !== 'new';
  const current = all.find((t) => t.id === now);
  return (
    <div className="flex h-[calc(100dvh-8.75rem)] flex-col gap-3 md:h-[calc(100dvh-7rem)]">
      <h1 className="sr-only">Terminal</h1>
      <div className="flex items-center gap-2">
        <nav aria-label="Terminal tersimpan" className="min-w-0 flex-1">
          {all.length > 0 && <div className="seg">{all.map((t) => <button key={t.id} aria-current={now === t.id ? 'true' : undefined} onClick={() => setActive(t.id)} className={now === t.id ? 'glow' : ''}>{t.name}{t.container && <span className="whitespace-pre"> di {t.machine}</span>}</button>)}</div>}
        </nav>
        {live.length > 1 && <button className="btn hidden md:block" aria-pressed={grid} onClick={() => setGrid(!grid)}>{grid ? 'Satu layar' : 'Berdampingan'}</button>}
        {all.length > 0 && <AddButton label="Terminal baru" open={now === 'new'} onClick={() => setActive(now === 'new' ? undefined : 'new')} />}
      </div>
      <Load data={data} error={error} retry={refresh}>
        {now === 'new' && <><Picker onPick={(t) => { void refresh().then(() => setActive(t.id)); }} />{!all.length && <Empty title="Terminal disimpan otomatis">Sekali dipilih, berikutnya tinggal ketuk namanya. Sesi di server tetap jalan walau tab ini ditutup.</Empty>}</>}
        <div className={`${now === 'new' ? 'hidden' : 'grid'} min-h-0 flex-1 auto-rows-fr gap-3 ${side ? 'md:grid-cols-2' : ''}`}>
          {live.map((t) => <TerminalPane key={t.id} id={t.id} name={t.name} shown={side || now === t.id} />)}
        </div>
        {current && <div className="flex justify-end"><Confirm key={current.id} label={`Hapus ${current.name}`} sure="Ya, akhiri sesinya" action={async () => { await api(`/terminals/${current.id}`, 'DELETE'); setOpened((o) => o.filter((x) => x !== current.id)); setActive(undefined); await refresh(); }} /></div>}
      </Load>
    </div>
  );
}
