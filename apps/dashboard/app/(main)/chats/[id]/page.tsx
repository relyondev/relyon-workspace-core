'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';
import { AGENT_NAMES, FollowUp, Question } from '@/components/tasks';
import { Load, Status } from '@/components/ui';
import { useApi, type Message, type Task } from '@/lib/api';
import { TASK, clock } from '@/lib/format';

export default function ChatDetail() {
  const { id } = useParams<{ id: string }>();
  const { data: task, error, refresh } = useApi<Task>(`/tasks/${id}`, 3000);
  const log = useApi<{ messages: Message[] }>(`/tasks/${id}/messages`, 15_000);
  const reload = log.refresh;
  useEffect(() => { void reload(); }, [task?.updated_at, reload]);
  const done = () => { void refresh(); void reload(); };
  const who = task?.agent ? AGENT_NAMES[task.agent] : 'Agent';
  return (
    <Load data={task} error={error} retry={refresh}>
      {task && (
        <div className="flex flex-col gap-5">
          <header>
            <Link className="text-sm text-accent underline underline-offset-4" href="/chats">Semua percakapan</Link>
            <div className="mt-3 flex flex-wrap items-center gap-3"><h1 className="wrap-any text-2xl!">{who}</h1><Status tone={TASK[task.status].tone}>{TASK[task.status].label}</Status></div>
            <p className="mt-1 text-sm text-soft">{task.project && `Project ${task.project}. `}<Link className="text-accent underline underline-offset-4" href={`/tasks/${id}`}>Buka task</Link></p>
          </header>
          <Load data={log.data} error={log.error} retry={reload}>
            <ol className="flex flex-col gap-3">{log.data?.messages.map((m) => (
              <li key={m.id} className={`max-w-[80ch] rounded-2xl px-4 py-3 ${m.role === 'user' ? 'ml-auto bg-raised' : 'panel mr-auto'}`}>
                <p className="mb-1 text-xs text-soft">{m.role === 'user' ? m.author : who}, {clock(m.at)}{m.kind === 'question' && ', bertanya'}{m.kind === 'error' && <span className="text-bad">, gagal</span>}</p>
                <p className="wrap-any whitespace-pre-wrap">{m.body}</p>
              </li>))}</ol>
          </Load>
          {(task.status === 'queued' || task.status === 'running') && <p role="status" className="text-sm text-soft">{task.status === 'queued' ? 'Menunggu giliran agent.' : `${who} sedang mengerjakan.`}</p>}
          {task.status === 'blocked' && <Question task={task} linked={false} onDone={done} />}
          {task.worker && (task.status === 'completed' || task.status === 'failed') && <FollowUp task={task} onDone={done} />}
        </div>
      )}
    </Load>
  );
}
