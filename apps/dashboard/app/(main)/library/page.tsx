'use client';
import { useState } from 'react';
import { Empty, ErrorText, Load } from '@/components/ui';
import { api, useAction, useApi, type Library } from '@/lib/api';

function Skill({ skill: s }: { skill: Library['skills'][number] }) {
  const [content, setContent] = useState<string>();
  const { busy, error, run } = useAction();
  return (
    <li className="p-4">
      <div className="flex items-start justify-between gap-4"><div className="min-w-0"><p className="wrap-any font-semibold">{s.name}</p><p className="wrap-any max-w-[70ch] text-soft">{s.description}</p>{s.problem && <p className="text-sm font-medium text-bad">{s.problem}</p>}</div>
        <button className="btn" disabled={busy} aria-expanded={content !== undefined} onClick={() => (content === undefined ? run(async () => setContent((await api<{ content: string }>(`/library/skills/${encodeURIComponent(s.name)}`)).content)) : setContent(undefined))}>{content === undefined ? 'Baca' : 'Tutup'}</button></div>
      <ErrorText>{error}</ErrorText>
      {content !== undefined && <pre className="wrap-any mt-3 max-h-[60dvh] overflow-auto whitespace-pre-wrap rounded-md bg-page p-3 text-sm">{content}</pre>}
    </li>
  );
}
function Group({ title, empty, children, count }: { title: string; empty: string; children: React.ReactNode; count: number }) {
  return <section><h2 className="mb-3">{title} <span className="font-normal text-soft">{count}</span></h2>{count ? <ul className="panel divide-y divide-line">{children}</ul> : <Empty title={empty} />}</section>;
}

export default function LibraryPage() {
  const { data, error, refresh } = useApi<Library>('/library', 10_000);
  return (
    <>
      <h1 className="pt-2">Library</h1>
      <p className="mb-6 mt-1 max-w-[65ch] text-soft">Dipakai bersama Claude Code, Codex, dan Antigravity. Isinya dari folder <code>library</code> di Agent Workspace.</p>
      <Load data={data} error={error} retry={refresh}>
        {data && <div className="flex flex-col gap-8">
          <Group title="Skills" count={data.skills.length} empty="Belum ada skill">{data.skills.map((s) => <Skill key={s.name} skill={s} />)}</Group>
          <Group title="Tools" count={data.tools.length} empty="Belum ada tool">{data.tools.map((t) => <li key={t.name} className="p-4"><p className="wrap-any font-semibold">{t.name}</p><p className="wrap-any max-w-[70ch] text-soft">{t.description}</p>{t.needs.length > 0 && <p className="wrap-any text-sm">Butuh secret {t.needs.join(', ')}</p>}{t.problem && <p className="text-sm font-medium text-bad">{t.problem}</p>}</li>)}</Group>
          <Group title="Plugin" count={data.plugins.length} empty="Belum ada plugin">{data.plugins.map((p) => <li key={p.name} className="p-4"><p className="wrap-any font-semibold">{p.name}</p><p className="wrap-any text-soft">{p.description}</p><p className="text-sm">{p.problem ?? `Untuk ${p.harnesses.join(', ')}`}</p></li>)}</Group>
        </div>}
      </Load>
    </>
  );
}
