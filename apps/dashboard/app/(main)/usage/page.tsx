'use client';
import { useState } from 'react';
import { Empty, Load, Status } from '@/components/ui';
import { useApi, type Usage } from '@/lib/api';
import { ago } from '@/lib/format';

const METRICS = [
  { key: 'output', label: 'Token keluar' }, { key: 'input', label: 'Token masuk' }, { key: 'cache_write', label: 'Cache ditulis' },
  { key: 'cache_read', label: 'Cache dibaca' }, { key: 'requests', label: 'Permintaan' },
] as const;
type Metric = (typeof METRICS)[number]['key'];
const RANGES = [7, 30, 90];
const HARNESS = { claude: 'Claude Code', codex: 'Codex' } as const;
const short = new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('id-ID');
const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** Bridge mengirim tiap 15 menit, jadi diam lebih dari dua jam berarti ada yang macet. */
const stale = (iso: string) => Date.now() - new Date(iso).getTime() > 2 * 3600_000;

/** Batas atas sumbu dibulatkan ke 1, 2, atau 5 kali pangkat sepuluh. */
function ceiling(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 5, 10].map((m) => m * p).find((v) => v >= max)!;
}

function Bars({ days, metric, label }: { days: Usage['by_day']; metric: Metric; label: string }) {
  const [at, setAt] = useState<number>();
  const top = ceiling(Math.max(...days.map((d) => d[metric])));
  const hover = at === undefined ? undefined : days[at];
  const every = Math.ceil(days.length / 6);
  return (
    <figure className="panel p-5">
      <figcaption className="flex min-h-6 flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-semibold">{label} per hari</span>
        <span className="text-soft" aria-live="polite">{hover ? <>{dayLabel(hover.day)}: <span className="font-semibold text-ink">{full.format(hover[metric])}</span></> : 'Arahkan ke batang untuk angka persisnya'}</span>
      </figcaption>
      <div className="mt-4 flex gap-3">
        <div aria-hidden className="flex h-48 w-12 shrink-0 flex-col justify-between text-right text-xs leading-none text-soft"><span>{short.format(top)}</span><span>{short.format(top / 2)}</span><span>0</span></div>
        <div className="min-w-0 flex-1">
          <div className="relative flex h-48 items-stretch border-b border-line" onMouseLeave={() => setAt(undefined)}>
            <span aria-hidden className="absolute inset-x-0 top-0 border-t border-line" /><span aria-hidden className="absolute inset-x-0 top-1/2 border-t border-line" />
            {days.map((d, i) => (
              <button key={d.day} type="button" className="relative flex min-w-0 flex-1 items-end justify-center px-px outline-none focus-visible:bg-raised" aria-label={`${dayLabel(d.day)}: ${full.format(d[metric])} ${label.toLowerCase()}`}
                onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(undefined)} onClick={() => setAt(i)}>
                <span className={`block w-full max-w-6 rounded-t bg-accent ${at === undefined || at === i ? '' : 'opacity-45'}`} style={{ height: `${(d[metric] / top) * 100}%`, minHeight: d[metric] > 0 ? 2 : 0 }} />
              </button>
            ))}
          </div>
          <div aria-hidden className="mt-2 flex text-xs text-soft">{days.map((d, i) => <span key={d.day} className="min-w-0 flex-1 whitespace-nowrap">{i % every === 0 ? dayLabel(d.day) : ''}</span>)}</div>
        </div>
      </div>
    </figure>
  );
}

type Totals = Usage['totals'];
function Table({ head, rows }: { head: string; rows: { key: string; name: React.ReactNode; totals: Totals }[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[36rem] text-sm tabular-nums">
        <thead><tr className="text-left text-soft"><th className="py-2 pr-4 font-normal">{head}</th>{METRICS.map((m) => <th key={m.key} className="py-2 pl-4 text-right font-normal">{m.label}</th>)}</tr></thead>
        <tbody className="divide-y divide-line border-t border-line">{rows.map((r) => <tr key={r.key}><td className="wrap-any py-3 pr-4">{r.name}</td>{METRICS.map((m) => <td key={m.key} className="py-3 pl-4 text-right" title={full.format(r.totals[m.key])}>{short.format(r.totals[m.key])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export default function UsagePage() {
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState<Metric>('output');
  const { data, error, refresh } = useApi<Usage>(`/usage?days=${days}`, 60_000);
  const label = METRICS.find((m) => m.key === metric)!.label;
  return (
    <>
      <h1>Pemakaian</h1>
      <p className="mb-5 mt-2 max-w-prose text-soft">Token Claude Code dan Codex dari log lokal tiap mesin, per hari WIB. Hanya angka yang dikirim, tanpa isi percakapan dan tanpa perkiraan biaya.</p>
      <div className="mb-5 flex flex-wrap gap-2" role="group" aria-label="Rentang waktu">{RANGES.map((d) => <button key={d} className={`btn ${days === d ? 'btn-main' : ''}`} aria-pressed={days === d} onClick={() => setDays(d)}>{d} hari</button>)}</div>
      <Load data={data} error={error} retry={refresh}>
        {data && (data.by_machine.length === 0 ? <Empty title="Belum ada data">Server mengirim sendiri tiap 15 menit. Untuk mesin lain, jalankan <span className="font-mono">ws usage push</span> dengan token peran Worker.</Empty> : (
          <div className="flex flex-col gap-6">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5" role="group" aria-label="Metrik grafik">
              {METRICS.map((m) => (
                <button key={m.key} type="button" aria-pressed={metric === m.key} title={full.format(data.totals[m.key])} onClick={() => setMetric(m.key)} className={`panel p-4 text-left ring-accent ${metric === m.key ? 'ring-2' : ''}`}>
                  <span className="block text-sm text-soft">{m.label}</span><span className="mt-1 block text-2xl font-light">{short.format(data.totals[m.key])}</span>
                </button>
              ))}
            </div>
            <Bars days={data.by_day} metric={metric} label={label} />
            <section className="panel p-5"><h2 className="mb-2">Per model</h2>{data.by_model.length ? <Table head="Model" rows={data.by_model.map((m) => ({ key: `${m.harness} ${m.model}`, name: <>{m.model}<span className="block text-soft">{HARNESS[m.harness]}</span></>, totals: m }))} /> : <p className="text-soft">Tidak ada pemakaian di rentang ini.</p>}</section>
            <section className="panel p-5"><h2 className="mb-2">Per mesin</h2><Table head="Mesin" rows={data.by_machine.map((m) => ({ key: m.machine, name: <>{m.machine}<span className="mt-1 block text-soft">{stale(m.last_seen) ? <Status tone="warn">Terakhir kirim {ago(m.last_seen)}</Status> : `Terakhir kirim ${ago(m.last_seen)}`}</span></>, totals: m }))} /></section>
            <details className="panel p-5"><summary className="cursor-pointer font-semibold">Angka per hari</summary><div className="mt-3"><Table head="Hari" rows={[...data.by_day].reverse().map((d) => ({ key: d.day, name: dayLabel(d.day), totals: d }))} /></div></details>
          </div>
        ))}
      </Load>
    </>
  );
}
