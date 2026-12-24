'use client';
import { useParams } from 'next/navigation';
import { ActivityList } from '@/components/activity';
import { ReviewPanel } from '@/components/review';
import { AGENT_NAMES, FollowUp, Question } from '@/components/tasks';
import { ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type Activity, type Task } from '@/lib/api';
import { TASK, clock } from '@/lib/format';

export default function TaskDetail() {
  const { id } = useParams<{ id: string }>();
  const { data: task, error, refresh } = useApi<Task>(`/tasks/${id}`, 3000);
  const log = useApi<{ activity: Activity[] }>(`/activity?target=${id}`, 3000);
  const { busy, error: failed, run } = useAction();
  const act = async (name: 'cancel' | 'retry') => { if (await run(() => api(`/tasks/${id}/${name}`, 'POST'))) { void refresh(); void log.refresh(); } };
  const open = task && ['queued', 'running', 'blocked'].includes(task.status);
  return (
    <Load data={task} error={error} retry={refresh}>
      {task && (
        <div className="flex flex-col gap-6">
          <header>
            <Status tone={TASK[task.status].tone}>{TASK[task.status].label}</Status>
            <h1 className="wrap-any mt-2">{task.title}</h1>
            <p className="mt-1 text-soft">Dibuat {task.source}, {clock(task.created_at)}{task.agent && `, untuk ${AGENT_NAMES[task.agent]}`}</p>
          </header>
          {task.status === 'blocked' && <Question task={task} linked={false} onDone={() => { void refresh(); void log.refresh(); }} />}
          {task.body && <p className="wrap-any max-w-[70ch] whitespace-pre-wrap">{task.body}</p>}
          {task.result && <section><h2 className="mb-2">Hasil</h2><p className="panel wrap-any whitespace-pre-wrap p-4">{task.result}</p></section>}
          {task.error && <section><h2 className="mb-2">Kenapa gagal</h2><p className="panel wrap-any whitespace-pre-wrap p-4">{task.error}</p></section>}
          {task.review && <ReviewPanel task={task} onDone={() => { void refresh(); void log.refresh(); }} />}
          <div className="flex flex-col items-start gap-2 empty:hidden">
            {open && <button className="btn" disabled={busy} onClick={() => act('cancel')}>Batalkan task</button>}
            {(task.status === 'failed' || task.status === 'cancelled') && <button className="btn btn-main" disabled={busy} onClick={() => act('retry')}>Ulangi task</button>}
            <ErrorText>{failed}</ErrorText>
          </div>
          {task.worker && (task.status === 'completed' || task.status === 'failed') && <FollowUp task={task} onDone={() => { void refresh(); void log.refresh(); }} />}
          <section><h2 className="mb-3">Riwayat</h2><Load data={log.data} error={log.error} retry={log.refresh}><ActivityList items={log.data?.activity ?? []} /></Load></section>
        </div>
      )}
    </Load>
  );
}
