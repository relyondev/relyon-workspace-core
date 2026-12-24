'use client';
import { useMemo, useState } from 'react';
import { BANK, Source } from '@/components/fact';
import { Empty, Load } from '@/components/ui';
import { useApi, type MemoryGraph } from '@/lib/api';

type Node = MemoryGraph['nodes'][number]; type Edge = MemoryGraph['edges'][number];
const KIND = { project: 'Project', agent: 'Agent', skill: 'Skill', note: 'Catatan' } as const;
const W = 960; const H = 620;

/** Tata letak gaya pegas. Posisi awal tetap, jadi grafnya tidak berubah bentuk setiap dibuka. */
function place(nodes: Node[], edges: Edge[]) {
  const p = nodes.map((n, i) => { const r = n.kind === 'note' ? 250 : 110; const a = i * 2.399963; return { x: W / 2 + Math.cos(a) * r, y: H / 2 + Math.sin(a) * r * 0.75, vx: 0, vy: 0 }; });
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  const links = edges.map((e) => [at.get(e.from)!, at.get(e.to)!] as const);
  for (let step = 0; step < 260; step++) {
    const heat = 1 - step / 260;
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) {
      const a = p[i]!; const b = p[j]!; const dx = a.x - b.x || 0.1; const dy = a.y - b.y || 0.1; const d2 = Math.max(dx * dx + dy * dy, 60);
      const hubs = Number(nodes[i]!.kind !== 'note') + Number(nodes[j]!.kind !== 'note'); const f = [900, 3200, 16000][hubs]! / d2; const d = Math.sqrt(d2);
      a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    }
    for (const [i, j] of links) { const a = p[i]!; const b = p[j]!; const dx = b.x - a.x; const dy = b.y - a.y; const d = Math.hypot(dx, dy) || 1; const f = (d - 90) * 0.03; a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f; }
    for (const q of p) { q.vx += (W / 2 - q.x) * 0.006; q.vy += (H / 2 - q.y) * 0.012; q.x = Math.min(W - 70, Math.max(70, q.x + q.vx * heat)); q.y = Math.min(H - 24, Math.max(24, q.y + q.vy * heat)); q.vx *= 0.6; q.vy *= 0.6; }
  }
  // Bentangkan ke seluruh bidang, sisakan tepi untuk label.
  const fit = (k: 'x' | 'y', lo: number, hi: number) => { const v = p.map((q) => q[k]); const min = Math.min(...v); const span = Math.max(...v) - min || 1; for (const q of p) q[k] = lo + ((q[k] - min) / span) * (hi - lo); };
  fit('x', 70, W - 70); fit('y', 30, H - 40);
  return new Map(nodes.map((n, i) => [n.id, p[i]!]));
}

/** Jenis dibedakan bentuk dan isi, bukan warna saja. */
function Mark({ kind }: { kind: Node['kind'] }) {
  if (kind === 'project') return <circle r="11" className="fill-accent" />;
  if (kind === 'agent') return <rect x="-9" y="-9" width="18" height="18" rx="4" className="fill-panel stroke-ink" strokeWidth="2" />;
  if (kind === 'skill') return <rect x="-8" y="-8" width="16" height="16" transform="rotate(45)" className="fill-ink" />;
  return <circle r="5" className="fill-soft" />;
}

export default function Graph() {
  const { data, error, refresh } = useApi<MemoryGraph>(`/memory/banks/${BANK}/graph`, 120_000);
  const [picked, setPicked] = useState<string>(); const [proof, setProof] = useState<string>();
  // Bentuk graf hanya dihitung ulang kalau isinya berubah, bukan setiap kali data dibaca ulang.
  const shape = data && `${data.nodes.length}:${data.edges.map((e) => e.from + e.to).join()}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pos = useMemo(() => (data ? place(data.nodes, data.edges) : new Map<string, { x: number; y: number }>()), [shape]);
  const pick = (id?: string) => { setPicked(id === picked ? undefined : id); setProof(undefined); };
  const node = data?.nodes.find((n) => n.id === picked);
  const mine = data?.edges.filter((e) => e.from === node?.id || e.to === node?.id) ?? [];
  const near = new Set(mine.flatMap((e) => [e.from, e.to]));
  const label = (id: string) => data?.nodes.find((n) => n.id === id);
  return (
    <>
      <h1>Graf pengetahuan</h1>
      <p className="mb-5 mt-2 max-w-prose text-soft">Hubungan antara catatan, project, skill, dan agent di memory. Tiap garis dibuat dari catatan yang bisa lo buka. Pilih satu titik untuk melihat buktinya.</p>
      <Load data={data} error={error} retry={refresh}>
        {data && (data.edges.length === 0 ? <Empty title="Belum ada hubungan yang punya bukti" /> : (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <ul className="flex flex-wrap gap-4 text-sm">{(['project', 'agent', 'skill', 'note'] as const).map((k) => { const c = data.nodes.filter((n) => n.kind === k).length; return c > 0 && <li key={k} className="flex items-center gap-2"><svg aria-hidden width="26" height="26" viewBox="-13 -13 26 26"><Mark kind={k} /></svg>{KIND[k]} <span className="text-soft">{c}</span></li>; })}</ul>
              <label className="flex items-center gap-2 text-sm text-soft">Pilih<select className="field w-56" value={picked ?? ''} onChange={(e) => { setPicked(e.target.value || undefined); setProof(undefined); }}><option value="">Semua</option>{(['project', 'agent', 'skill', 'note'] as const).map((k) => <optgroup key={k} label={KIND[k]}>{data.nodes.filter((n) => n.kind === k).map((n) => <option key={n.id} value={n.id}>{n.label} ({n.links})</option>)}</optgroup>)}</select></label>
            </div>
            <div className="panel overflow-auto">
              <svg viewBox={`0 0 ${W} ${H}`} className="block w-full min-w-[44rem]" role="group" aria-label="Graf hubungan catatan" onClick={() => pick(undefined)}>
                {data.edges.map((e) => { const a = pos.get(e.from); const b = pos.get(e.to); const on = !picked || e.from === picked || e.to === picked; return a && b && <line key={e.from + e.to} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={on && picked ? 'stroke-accent' : 'stroke-soft'} strokeWidth={Math.min(1 + Math.log2(e.count) * 0.4, 4)} opacity={on ? (picked ? 0.9 : 0.35) : 0.07} />; })}
                {data.nodes.map((n) => { const q = pos.get(n.id); const on = !picked || near.has(n.id) || n.id === picked; const named = n.kind !== 'note' || (picked && on); return q && (
                  <g key={n.id} transform={`translate(${q.x} ${q.y})`} role="button" tabIndex={n.kind === 'note' ? -1 : 0} aria-label={`${KIND[n.kind]} ${n.label}, ${n.links} hubungan`} aria-pressed={n.id === picked} className="cursor-pointer" opacity={on ? 1 : 0.2}
                    onClick={(e) => { e.stopPropagation(); pick(n.id); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(n.id); } }}>
                    <title>{n.label}</title><circle r="16" fill="transparent" /><Mark kind={n.kind} />
                    {named && <text y={n.kind === 'note' ? 17 : 26} textAnchor="middle" className="fill-ink stroke-page" strokeWidth="3" paintOrder="stroke" fontSize={n.kind === 'note' ? 10 : 13} fontWeight={n.kind === 'note' ? 400 : 600}>{n.label.length > 26 ? `${n.label.slice(0, 25)}…` : n.label}</text>}
                  </g>); })}
              </svg>
            </div>
            {node && (
              <section className="panel p-5" aria-label={`Hubungan ${node.label}`}>
                <h2 className="wrap-any">{node.label}</h2><p className="mb-3 text-sm text-soft">{KIND[node.kind]}, {node.links} hubungan</p>
                <ul className="divide-y divide-line border-t border-line">{mine.map((e) => { const other = label(e.from === node.id ? e.to : e.from)!; return (
                  <li key={e.from + e.to} className="py-4">
                    <p><button className="wrap-any text-left font-semibold underline-offset-4 hover:underline" onClick={() => pick(other.id)}>{other.label}</button> <span className="text-sm text-soft">{KIND[other.kind]}. {e.reason}, {e.count} bukti.</span></p>
                    <ul className="mt-2 flex flex-col gap-2 text-sm">{e.evidence.map((v) => { const k = e.from + e.to + v.memory_id; return <li key={k} className="wrap-any border-l-2 border-line pl-3">{v.text} <button className="text-accent underline underline-offset-4" aria-expanded={proof === k} onClick={() => setProof(proof === k ? undefined : k)}>{proof === k ? 'Tutup' : 'Sumber'}</button>{proof === k && <Source id={v.memory_id} />}</li>; })}</ul>
                  </li>); })}</ul>
              </section>
            )}
          </div>
        ))}
      </Load>
    </>
  );
}
