'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { DESTINATIONS, icon } from './shell-nav';

export function Palette() {
  const router = useRouter();
  const box = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const found = DESTINATIONS.filter((d) => `${d.label} ${d.words ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const open = () => { setQ(''); setAt(0); if (!box.current?.open) box.current?.showModal(); };
  const go = (href: string) => { box.current?.close(); router.push(href); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !(e.target as Element).closest?.('.xterm')) { e.preventDefault(); open(); } };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  return (
    <>
      <button className="btn btn-icon" aria-label="Cari menu" onClick={open}>{icon('M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5')}</button>
      <dialog ref={box} aria-label="Cari menu" className="glass-solid mx-auto mt-[12vh] w-[min(560px,calc(100vw-32px))] p-2 text-ink" onClick={(e) => { if (e.target === box.current) box.current?.close(); }}>
        <input autoFocus className="field" placeholder="Mau ke mana?" aria-label="Cari" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && found[at]) { e.preventDefault(); go(found[at].href); }
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (found.length) setAt((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length); }
          }} />
        <ul className="mt-2 max-h-[50dvh] overflow-y-auto">
          {found.map((d, i) => <li key={d.href}><button className={`flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left ${i === at ? 'bg-page' : ''}`} onPointerMove={() => setAt(i)} onClick={() => go(d.href)}><span className="text-soft">{d.icon}</span>{d.label}</button></li>)}
          {!found.length && <li className="p-4 text-center text-soft">Nggak ketemu</li>}
        </ul>
      </dialog>
    </>
  );
}
