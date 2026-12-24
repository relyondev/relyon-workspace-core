'use client';
import { AGENT_NAMES } from '@/components/tasks';
import { Status } from '@/components/ui';
import type { WorkflowRunStep, WorkflowStep } from '@/lib/api';
import { STEP } from '@/lib/format';

const W = 228; const H = 84; const GX = 72; const GY = 20; const PAD = 16;

/** Pohon dirapikan: daun mengisi baris berurutan, induk berada di tengah anak-anaknya. */
export function layout(steps: WorkflowStep[]) {
  const kids = new Map<string | null, WorkflowStep[]>();
  for (const s of steps) kids.set(s.parent, [...(kids.get(s.parent) ?? []), s]);
  const pos = new Map<string, { x: number; y: number }>();
  let row = 0; let depthMax = 0;
  const walk = (s: WorkflowStep, depth: number): number => {
    depthMax = Math.max(depthMax, depth);
    const c = kids.get(s.id) ?? [];
    const y = c.length ? (() => { const ys = c.map((k) => walk(k, depth + 1)); return (ys[0]! + ys.at(-1)!) / 2; })() : row++;
    pos.set(s.id, { x: PAD + depth * (W + GX), y: PAD + y * (H + GY) });
    return y;
  };
  for (const r of kids.get(null) ?? []) walk(r, 0);
  return { pos, width: PAD * 2 + (depthMax + 1) * W + depthMax * GX, height: PAD * 2 + Math.max(row, 1) * H + (Math.max(row, 1) - 1) * GY };
}

/** Nomor langkah mengikuti urutan jalan di gateway (tingkat demi tingkat dari langkah awal), bukan urutan array. */
function numbers(steps: WorkflowStep[]): Map<string, number> {
  const out = new Map<string, number>();
  const queue = steps.filter((s) => s.parent === null);
  while (queue.length) {
    const s = queue.shift()!;
    if (out.has(s.id)) continue;
    out.set(s.id, out.size + 1);
    queue.push(...steps.filter((k) => k.parent === s.id));
  }
  return out;
}

/** Kanvas: tiap langkah satu kartu, garis dari induk ke anak. Struktur diubah lewat panel di sampingnya. */
export function WorkflowCanvas({ steps, selected, onSelect, status }: { steps: WorkflowStep[]; selected: string | null; onSelect: (id: string) => void; status?: Map<string, WorkflowRunStep['status']> }) {
  const { pos, width, height } = layout(steps);
  const num = numbers(steps);
  return (
    <div className="panel overflow-auto" role="group" aria-label="Langkah alur" tabIndex={0}>
      <div className="relative" style={{ width, height }}>
        <svg aria-hidden className="absolute inset-0" width={width} height={height} fill="none" stroke="currentColor" strokeWidth="1.5">
          {steps.filter((s) => s.parent && pos.has(s.parent) && pos.has(s.id)).map((s) => {
            const a = pos.get(s.parent!)!; const b = pos.get(s.id)!;
            const x1 = a.x + W; const y1 = a.y + H / 2; const x2 = b.x; const y2 = b.y + H / 2; const mid = (x1 + x2) / 2;
            return <path key={s.id} d={`M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`} className="text-soft" opacity=".55" />;
          })}
        </svg>
        {steps.map((s) => {
          const p = pos.get(s.id);
          if (!p) return null;
          const st = status?.get(s.id);
          return (
            <button key={s.id} type="button" onClick={() => onSelect(s.id)} aria-pressed={selected === s.id} style={{ left: p.x, top: p.y, width: W, height: H }}
              className={`absolute flex flex-col justify-between rounded-2xl bg-raised p-3 text-left shadow-sm ring-1 transition-shadow ${selected === s.id ? 'ring-2 ring-accent' : 'ring-line hover:ring-soft'}`}>
              <span className="flex items-start justify-between gap-2">
                <span className="wrap-any line-clamp-2 text-sm font-semibold">{num.get(s.id)}. {s.title}</span>
                {st && <Status tone={STEP[st].tone}>{STEP[st].label}</Status>}
              </span>
              <span className="truncate text-xs text-soft">{s.agent ? AGENT_NAMES[s.agent] : 'Agent yang siap'}{s.parent === null ? ', langkah awal' : ''}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
