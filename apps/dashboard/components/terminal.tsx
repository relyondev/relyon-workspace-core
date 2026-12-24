'use client';
import '@xterm/xterm/css/xterm.css';
import type { Terminal as XTerm } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

const KEYS = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C']] as const;
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export function TerminalPane({ id, name, shown }: { id: string; name: string; shown: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<XTerm>(undefined);
  const fit = useRef<() => void>(undefined);
  const send = useRef<(data: string) => void>(undefined);
  const ctrl = useRef(false);
  const [ctrlOn, setCtrlOn] = useState(false);
  const [state, setState] = useState<{ kind: 'opening' | 'live' | 'retry' } | { kind: 'ended'; why: string }>({ kind: 'opening' });
  const [run, setRun] = useState(0);

  useEffect(() => {
    let off = false;
    let clean = () => {};
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (off || !box.current) return;
      const t = new Terminal({ fontSize: 14, fontFamily: '"Geist Mono Variable", ui-monospace, Menlo, Consolas, monospace', cursorBlink: true, scrollback: 5000, theme: { background: '#121316', foreground: '#e6ecf1', cursor: '#9fc6ff' } });
      const addon = new FitAddon();
      t.loadAddon(addon); t.open(box.current); addon.fit();
      term.current = t;

      // One request at a time keeps keystrokes in order; typing meanwhile is sent together next.
      let waiting = ''; let busy = false;
      const flush = async () => {
        if (busy || !waiting) return;
        busy = true;
        const data = waiting; waiting = '';
        try { await api(`/terminals/${id}/input`, 'POST', { data }); } catch { /* the stream reports a lost session */ }
        busy = false; void flush();
      };
      send.current = (data) => { waiting += data; void flush(); };
      // Replayed output contains old terminal queries. Answering them again would type junk into the shell.
      let replaying = false;
      t.onData((d) => {
        if (replaying) return;
        if (ctrl.current && /^[a-z]$/i.test(d)) d = String.fromCharCode(d.toUpperCase().charCodeAt(0) - 64);
        if (ctrl.current) { ctrl.current = false; setCtrlOn(false); }
        send.current!(d);
      });

      const source = new EventSource(`/api/v1/terminals/${id}/stream?cols=${t.cols}&rows=${t.rows}`);
      source.onopen = () => { t.reset(); setState({ kind: 'live' }); }; // the server replays the screen
      source.addEventListener('replay', (e) => { replaying = true; t.write(bytes(JSON.parse((e as MessageEvent<string>).data)), () => { replaying = false; }); });
      source.addEventListener('data', (e) => t.write(bytes(JSON.parse((e as MessageEvent<string>).data))));
      source.addEventListener('end', (e) => { source.close(); setState({ kind: 'ended', why: JSON.parse((e as MessageEvent<string>).data) }); });
      source.onerror = () => setState(source.readyState === EventSource.CLOSED ? { kind: 'ended', why: 'Koneksi ke gateway gagal.' } : { kind: 'retry' });

      let timer: ReturnType<typeof setTimeout>;
      fit.current = () => { if (box.current?.offsetWidth) addon.fit(); };
      const watcher = new ResizeObserver(() => fit.current!());
      watcher.observe(box.current);
      t.onResize((size) => { clearTimeout(timer); timer = setTimeout(() => void api(`/terminals/${id}/resize`, 'POST', size).catch(() => undefined), 150); });
      clean = () => { clearTimeout(timer); watcher.disconnect(); source.close(); t.dispose(); };
    })();
    return () => { off = true; clean(); };
  }, [id, run]);

  useEffect(() => { if (shown) { fit.current?.(); if (matchMedia('(hover: hover)').matches) term.current?.focus(); } }, [shown, state.kind]);

  return (
    <section aria-label={name} className={`${shown ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-col overflow-hidden rounded-lg bg-[#121316] shadow-[var(--gl-face)]`}>
      <div className="relative min-h-0 flex-1 p-2">
        <div ref={box} className="h-full" />
        {state.kind !== 'live' && <div role="status" className="absolute inset-x-2 bottom-2 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-raised p-3 text-ink">
          <span>{state.kind === 'opening' ? 'Membuka…' : state.kind === 'retry' ? 'Koneksi putus, menyambung lagi…' : state.kind === 'ended' && state.why}</span>
          {state.kind === 'ended' && <button className="btn btn-main" onClick={() => { setState({ kind: 'opening' }); setRun(run + 1); }}>Buka lagi</button>}
        </div>}
      </div>
      <div className="flex gap-1 overflow-x-auto border-t border-[#2a2d33] p-1 md:hidden">
        {/* Keep focus in the terminal, so the phone keyboard stays open. */}
        <button aria-pressed={ctrlOn} onPointerDown={(e) => e.preventDefault()} onClick={() => { ctrl.current = !ctrlOn; setCtrlOn(!ctrlOn); }} className="min-h-11 shrink-0 rounded-md px-3 font-semibold text-[#e6ecf1] aria-pressed:bg-[#9fc6ff] aria-pressed:text-[#0c1a3a]">Ctrl</button>
        {KEYS.map(([label, data]) => <button key={label} onPointerDown={(e) => e.preventDefault()} onClick={() => send.current?.(data)} className="min-h-11 shrink-0 rounded-md px-3 font-semibold text-[#e6ecf1]">{label}</button>)}
      </div>
    </section>
  );
}
