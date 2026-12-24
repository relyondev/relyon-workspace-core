'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Load, Status } from '@/components/ui';
import { useApi, type Blueprint } from '@/lib/api';
import { CONNECTION, type Tone } from '@/lib/format';

type Node = Blueprint['nodes'][number]; type Kind = Node['kind'];
const KIND: Record<Kind, string> = { workspace: 'Pusat', client: 'Akses harness', automation: 'Jadwal dan alur', module: 'Modul', service: 'Layanan', machine: 'Server', agent: 'Agent', project: 'Project' };
const COLUMNS: Kind[][] = [['client', 'automation'], ['workspace'], ['module', 'service', 'machine'], ['agent'], ['project']];
const DOT: Partial<Record<Tone, string>> = { good: 'fill-good', warn: 'fill-warn', bad: 'fill-bad', ask: 'fill-warn' };
const BOX = 176; const TALL = 42; const STEP = 52; const HEAD = 30; const COL = 236; const PAD = 12;
const short = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join('')}…` : s);

/** Kolom tetap dari kiri ke kanan, jadi posisi titik tidak melompat saat data diperbarui. */
function place(nodes: Node[]) {
  const pos = new Map<string, { x: number; y: number }>(); const heads: { x: number; y: number; text: string }[] = []; const bottoms: number[] = [];
  const groups = COLUMNS.map((kinds) => kinds.map((k) => nodes.filter((n) => n.kind === k)).filter((g) => g.length)).filter((g) => g.length);
  const height = (g: Node[][]) => g.reduce((h, x) => h + HEAD + x.length * STEP + 12, 0);
  const full = Math.max(...groups.map(height));
  groups.forEach((g, i) => {
    let y = PAD + (full - height(g)) / 2;
    for (const list of g) {
      heads.push({ x: PAD + i * COL, y: y + 18, text: KIND[list[0]!.kind] }); y += HEAD;
      for (const n of list) { pos.set(n.id, { x: PAD + i * COL, y }); y += STEP; }
      y += 12;
    }
    bottoms.push(y);
  });
  return { pos, heads, width: PAD * 2 + (groups.length - 1) * COL + BOX, height: Math.max(...bottoms) };
}

export default function BlueprintPage() {
  const { data, error, refresh } = useApi<Blueprint>('/blueprint', 15_000);
  const [picked, setPicked] = useState<string>();
  const map = useMemo(() => (data ? place(data.nodes) : undefined), [data]);
  const node = data?.nodes.find((n) => n.id === picked);
  const mine = node ? data!.edges.filter((e) => e.from === node.id || e.to === node.id) : [];
  const near = new Set(mine.flatMap((e) => [e.from, e.to]));
  const pick = (id?: string) => setPicked(id === picked ? undefined : id);
  const attention = data?.nodes.filter((n) => n.status === 'disconnected' || n.status === 'degraded') ?? [];
  return (
    <>
      <h1>Blueprint</h1>
      <p className="mb-5 mt-1 max-w-[65ch] text-soft">Peta Workspace dari data yang tercatat sekarang. Pilih satu kotak untuk melihat hubungannya.</p>
      <Load data={data} error={error} retry={refresh}>
        {data && map && (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p role="status">{attention.length ? <>Perlu perhatian: {attention.map((n, i) => <span key={n.id}>{i > 0 && ', '}<button className="font-semibold underline underline-offset-4" onClick={() => setPicked(n.id)}>{n.label}</button></span>)}.</> : 'Tidak ada yang putus atau terganggu.'}</p>
              <label className="flex items-center gap-2 text-sm text-soft">Pilih<select className="field w-56" value={node ? picked : ''} onChange={(e) => setPicked(e.target.value || undefined)}><option value="">Semua</option>{COLUMNS.flat().map((k) => { const list = data.nodes.filter((n) => n.kind === k); return list.length > 0 && <optgroup key={k} label={KIND[k]}>{list.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</optgroup>; })}</select></label>
            </div>
            <div className={`grid items-start gap-5 ${node ? '2xl:grid-cols-[minmax(0,1fr)_20rem]' : ''}`}>
              {node && (
                <section className="panel p-5 md:order-2" aria-label={`Hubungan ${node.label}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2"><h2 className="wrap-any min-w-0">{node.label}</h2>{node.status && <Status tone={CONNECTION[node.status].tone}>{CONNECTION[node.status].label}</Status>}</div>
                  <p className="mt-1 text-sm text-soft">{KIND[node.kind]}</p>
                  {node.detail && <p className="wrap-any mt-2">{node.detail}</p>}
                  <Link className="btn mt-4 inline-flex items-center" href={node.href}>Buka</Link>
                  {mine.length > 0 ? <ul className="mt-4 divide-y divide-line border-t border-line">{mine.map((e) => { const other = data.nodes.find((n) => n.id === (e.from === node.id ? e.to : e.from))!; return <li key={e.from + e.to} className="py-3"><button className="wrap-any text-left font-semibold underline-offset-4 hover:underline" onClick={() => setPicked(other.id)}>{other.label}</button><p className="wrap-any text-sm text-soft">{e.reason}</p></li>; })}</ul> : <p className="mt-4 text-sm text-soft">Belum ada hubungan yang tercatat.</p>}
                </section>
              )}
              <div className="panel overflow-auto">
                <svg viewBox={`0 0 ${map.width} ${map.height}`} style={{ minWidth: map.width * 0.8, maxWidth: map.width * 1.25 }} className="mx-auto block w-full" role="group" aria-label="Peta Workspace" onClick={() => pick(undefined)}>
                  {data.edges.map((e) => {
                    const a = map.pos.get(e.from)!; const b = map.pos.get(e.to)!; const on = !node || e.from === node.id || e.to === node.id;
                    const x1 = a.x + BOX; const x2 = b.x; const bend = Math.max(24, (x2 - x1) / 2);
                    return <path key={e.from + e.to} d={`M${x1} ${a.y + TALL / 2}C${x1 + bend} ${a.y + TALL / 2} ${x2 - bend} ${b.y + TALL / 2} ${x2} ${b.y + TALL / 2}`} fill="none" className={node && on ? 'stroke-accent' : 'stroke-soft'} strokeWidth="1.5" opacity={on ? (node ? 0.9 : 0.35) : 0.07} />;
                  })}
                  {map.heads.map((h) => <text key={h.text} x={h.x} y={h.y} fontSize="12" className="fill-soft">{h.text}</text>)}
                  {data.nodes.map((n) => {
                    const p = map.pos.get(n.id)!; const on = !node || n.id === node.id || near.has(n.id); const state = n.status && CONNECTION[n.status];
                    return (
                      <g key={n.id} transform={`translate(${p.x} ${p.y})`} role="button" tabIndex={0} aria-pressed={n.id === picked} aria-label={`${KIND[n.kind]} ${n.label}${state ? `, ${state.label}` : ''}`} className="cursor-pointer" opacity={on ? 1 : 0.3}
                        onClick={(e) => { e.stopPropagation(); pick(n.id); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(n.id); } }}>
                        <title>{n.label}</title>
                        <rect width={BOX} height={TALL} rx="12" strokeWidth={n.id === picked ? 2 : 1} className={`fill-raised ${n.id === picked ? 'stroke-accent' : 'stroke-line'}`} />
                        {state && <circle cx="16" cy={TALL / 2} r="4" className={DOT[state.tone] ?? 'fill-soft'} />}
                        <text x={state ? 28 : 14} y={state && n.status !== 'connected' ? 18 : 26} fontSize="13" fontWeight="500" className="fill-ink">{short(n.label, state ? 20 : 22)}</text>
                        {state && n.status !== 'connected' && <text x="28" y="33" fontSize="11" className="fill-soft">{state.label}</text>}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
            {data.hidden > 0 && <p className="text-sm text-soft">{data.hidden} project atau client lain tidak ditampilkan supaya petanya tetap terbaca.</p>}
          </div>
        )}
      </Load>
    </>
  );
}
