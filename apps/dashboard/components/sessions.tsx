import Link from 'next/link';
import { Empty, Status } from './ui';
import type { Session } from '@/lib/api';
import { SESSION, ago } from '@/lib/format';

export function Sessions({ sessions }: { sessions: Session[] }) {
  if (!sessions.length) return <Empty title="Belum ada sesi agent">Sesi muncul di sini setelah worker terhubung ke gateway.</Empty>;
  return (
    <ul className="panel divide-y divide-line">
      {sessions.map((s) => (
        <li key={s.id} className="p-4">
          <div className="flex items-center justify-between gap-4"><p className="font-semibold">{s.harness} <span className="font-normal text-soft">di {s.worker}</span></p><Status tone={SESSION[s.state].tone}>{SESSION[s.state].label}</Status></div>
          {s.task_id && <p className="mt-1"><Link className="wrap-any text-accent underline underline-offset-4" href={`/tasks/${s.task_id}`}>{s.task_title ?? 'Buka task'}</Link></p>}
          {s.last_output && <pre className="wrap-any mt-3 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-page p-3 text-sm">{s.last_output}</pre>}
          <p className="mt-2 text-sm text-soft">Terakhir melapor {ago(s.seen_at)}</p>
        </li>
      ))}
    </ul>
  );
}
