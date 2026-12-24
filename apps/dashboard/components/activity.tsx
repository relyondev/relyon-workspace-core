import { Empty } from './ui';
import type { Activity } from '@/lib/api';
import { ACTION, clock } from '@/lib/format';

export function ActivityList({ items }: { items: Activity[] }) {
  if (!items.length) return <Empty title="Belum ada aktivitas" />;
  return (
    <ol className="panel divide-y divide-line">
      {items.map((a) => (
        <li key={a.id} className="grid gap-x-6 gap-y-1 px-4 py-3 md:grid-cols-[9rem_minmax(0,1fr)]">
          <time dateTime={a.at} className="text-sm text-soft md:pt-0.5">{clock(a.at)}</time>
          <p className="wrap-any"><span className="font-semibold">{a.actor}</span> {ACTION[a.action] ?? a.action}{a.outcome !== 'ok' && <span className="font-semibold text-bad"> ({a.outcome === 'denied' ? 'ditolak' : 'error'})</span>}{a.detail && <span className="block whitespace-pre-wrap text-soft">{a.detail}</span>}</p>
        </li>
      ))}
    </ol>
  );
}
