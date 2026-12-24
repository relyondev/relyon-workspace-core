'use client';
import { useState } from 'react';
import { ActivityList } from '@/components/activity';
import { ErrorText, Load } from '@/components/ui';
import { api, useAction, useApi, type Activity } from '@/lib/api';

const PAGE = 50;

export default function ActivityPage() {
  const { data, error, refresh } = useApi<{ activity: Activity[] }>(`/activity?limit=${PAGE}`);
  const [older, setOlder] = useState<Activity[]>([]);
  const [end, setEnd] = useState(false);
  const { busy, error: failed, run } = useAction();
  // New rows push old ones off the live page, so merge by id instead of concatenating.
  const items = [...new Map([...(data?.activity ?? []), ...older].map((a) => [a.id, a])).values()].sort((a, b) => b.id - a.id);
  const more = () => run(async () => {
    const res = await api<{ activity: Activity[] }>(`/activity?limit=${PAGE}&before=${items.at(-1)!.id}`);
    setOlder([...items, ...res.activity]);
    setEnd(res.activity.length < PAGE);
  });
  return (
    <>
      <h1 className="mb-4">Aktivitas</h1>
      <Load data={data} error={error} retry={refresh}>
        <ActivityList items={items} />
        {!end && items.length >= PAGE && <button className="btn mt-4" disabled={busy} onClick={more}>{busy ? 'Memuat…' : 'Muat yang lama'}</button>}
        <ErrorText>{failed}</ErrorText>
      </Load>
    </>
  );
}
