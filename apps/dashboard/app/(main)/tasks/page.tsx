'use client';
import { NewTask, TaskRow } from '@/components/tasks';
import { Empty, Load } from '@/components/ui';
import { useApi, type Task, type TaskStatus } from '@/lib/api';

const GROUPS: { title: string; of: TaskStatus[] }[] = [
  { title: 'Nunggu lo', of: ['blocked'] }, { title: 'Jalan', of: ['running'] }, { title: 'Inbox', of: ['queued'] }, { title: 'Selesai', of: ['completed', 'failed', 'cancelled'] },
];

export default function Tasks() {
  const { data, error, refresh } = useApi<{ tasks: Task[] }>('/tasks');
  return (
    <>
      <h1 className="mb-4">Task</h1>
      <div className="mb-8"><NewTask onCreated={refresh} /></div>
      <Load data={data} error={error} retry={refresh}>
        {data?.tasks.length === 0 ? <Empty title="Belum ada task">Task dari lo, ChatGPT, atau agent lain akan muncul di sini.</Empty> : (
          <div className="flex flex-col gap-8">
            {GROUPS.map((g) => {
              const list = data?.tasks.filter((t) => g.of.includes(t.status)) ?? [];
              return list.length ? <section key={g.title}><h2 className="mb-3">{g.title} <span className="font-normal text-soft">{list.length}</span></h2><ul className="panel divide-y divide-line overflow-hidden">{list.map((t) => <TaskRow key={t.id} task={t} />)}</ul></section> : null;
            })}
          </div>
        )}
      </Load>
    </>
  );
}
