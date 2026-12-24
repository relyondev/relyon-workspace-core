'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Empty, ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type ComposeReview, type Deployment, type Machine } from '@/lib/api';
import { TASK, ago } from '@/lib/format';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

function Choice<T extends string | boolean>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <fieldset><legend className="mb-1 font-semibold">{label}</legend>
      <div className="seg">{options.map(([v, text]) => <label key={String(v)} className="cursor-pointer has-checked:bg-raised has-checked:text-ink has-checked:shadow-[var(--gl-face)] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"><input type="radio" className="sr-only" name={label} checked={value === v} onChange={() => onChange(v)} />{text}</label>)}</div>
    </fieldset>
  );
}
const YN: [boolean, string][] = [[true, 'Ya'], [false, 'Tidak']];

export default function Deploy() {
  const router = useRouter();
  const machines = useApi<{ machines: Machine[] }>('/machines', 15_000);
  const past = useApi<{ deployments: Deployment[] }>('/deployments');
  const [source, setSource] = useState<'github' | 'compose'>('github');
  const [f, setF] = useState({ repo: '', branch: '', compose: '', project: '', domain: '', push: '' });
  const [named, setNamed] = useState(false);
  const [isPublic, setPublic] = useState(true);
  const [useDomain, setUseDomain] = useState(true);
  const [usePush, setUsePush] = useState(false);
  const [auto, setAuto] = useState(false);
  const [server, setServer] = useState('');
  const [review, setReview] = useState<ComposeReview | string>();
  const { busy, error, run } = useAction();
  const target = server || machines.data?.machines.find((m) => m.status === 'online')?.id || machines.data?.machines[0]?.id || '';
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  useEffect(() => {
    setReview(undefined);
    if (source !== 'compose' || !f.compose.trim()) return;
    let on = true;
    const t = setTimeout(() => void api<ComposeReview>('/deployments/review', 'POST', { compose: f.compose }).then((r) => on && setReview(r), (e: Error) => on && setReview(e.message)), 500);
    return () => { on = false; clearTimeout(t); };
  }, [source, f.compose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    await run(async () => {
      const d = await api<Deployment>('/deployments', 'POST', {
        source, machine_id: target, project: f.project, public: isPublic, auto_deploy: auto && (source === 'github' || usePush),
        ...(source === 'github' ? { repo: f.repo.trim().replace(/\.git\/?$/, ''), ...(f.branch.trim() && { branch: f.branch }) } : { compose: f.compose }),
        ...(isPublic && useDomain && { domain: f.domain }), ...(usePush && { push_repo: f.push }),
      });
      router.push(`/tasks/${d.task_id}`);
    });
  };
  const text = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false, required: true } as const;
  return (
    <>
      <h1 className="mb-5 pt-2">Deploy</h1>
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <form onSubmit={submit} className="panel flex flex-col gap-5 p-5">
          <Choice label="Sumber" value={source} options={[['github', 'Repo GitHub'], ['compose', 'Compose YAML']]} onChange={setSource} />
          {source === 'github' ? <>
            <label className="font-semibold">Link repo<input type="url" className="field mt-1 font-normal" placeholder="https://github.com/user/repo" {...text} value={f.repo} onChange={(e) => setF({ ...f, repo: e.target.value, project: named ? f.project : slug(e.target.value.trim().replace(/\.git\/?$/, '').match(/github\.com\/[^/]+\/([^/]+)/)?.[1] ?? '') })} /></label>
            <label className="font-semibold">Branch <span className="font-normal text-soft">kosong berarti default</span><input className="field mt-1 font-normal" {...text} required={false} value={f.branch} onChange={set('branch')} /></label>
          </> : <div>
            <label className="font-semibold">Isi compose.yaml<textarea className="field mt-1 min-h-64 whitespace-pre font-mono font-normal" placeholder={'services:\n  web:\n    image: nginx:alpine'} {...text} value={f.compose} onChange={set('compose')} /></label>
            {typeof review === 'string' ? <ErrorText>{review}</ErrorText> : review && <div role="status" className="mt-2 text-sm"><p>{review.services.length} service: {review.services.join(', ')}</p>{review.risks.length > 0 && <><p className="mt-2 font-semibold">Perlu lo tahu:</p><ul className="list-disc pl-5">{review.risks.map((r) => <li key={r} className="wrap-any">{r}</li>)}</ul></>}</div>}
          </div>}
          <label className="font-semibold">Nama project<input className="field mt-1 font-normal" pattern="[a-z0-9][a-z0-9\-]+" title="Huruf kecil, angka, dan tanda hubung" {...text} value={f.project} onChange={(e) => { setNamed(true); set('project')(e); }} /></label>
          {(machines.data?.machines.length ?? 0) > 1 && <label className="font-semibold">Server<select className="field mt-1 font-normal" value={target} onChange={(e) => setServer(e.target.value)}>{machines.data!.machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
          <Choice label="Bisa diakses publik?" value={isPublic} options={YN} onChange={setPublic} />
          {isPublic && <Choice label="Pakai domain?" value={useDomain} options={YN} onChange={setUseDomain} />}
          {isPublic && useDomain && <label className="font-semibold">Nama domain<input className="field mt-1 font-normal" placeholder="app.relyon.dev" inputMode="url" {...text} value={f.domain} onChange={set('domain')} /></label>}
          <Choice label="Push ke GitHub?" value={usePush} options={YN} onChange={setUsePush} />
          {usePush && <label className="font-semibold">Nama repo<input className="field mt-1 font-normal" placeholder="relyondev/nama-repo" {...text} value={f.push} onChange={set('push')} /><span className="text-sm font-normal text-soft">Repo baru dibuat private.</span></label>}
          {(source === 'github' || usePush) && <Choice label="Deploy otomatis tiap ada push?" value={auto} options={YN} onChange={setAuto} />}
          <ErrorText>{error ?? machines.error?.message}</ErrorText>
          {machines.data && !target ? <p>Hubungkan server dulu di <Link className="font-semibold text-accent underline underline-offset-4" href="/machines">Machine</Link>.</p>
            : <div><button className="btn btn-main w-full sm:w-auto" disabled={busy || !target || typeof review === 'string'}>{busy ? 'Mengirim…' : 'Deploy'}</button><p className="mt-2 text-sm text-soft">Agent yang mengerjakan. Lo cuma ditanya kalau ada bentrok atau secret yang kurang.</p></div>}
        </form>
        <section><h2 className="mb-3">Riwayat</h2>
          <Load data={past.data} error={past.error} retry={past.refresh}>
            {past.data?.deployments.length ? <ul className="panel divide-y divide-line overflow-hidden">{past.data.deployments.map((d) => <li key={d.id}><Link href={`/tasks/${d.task_id}`} className="flex min-h-16 items-center justify-between gap-4 px-4 py-3 hover:bg-page"><span className="min-w-0"><span className="wrap-any block font-semibold">{d.project}</span><span className="wrap-any block text-sm text-soft">{d.domain ?? (d.public ? 'Publik lewat port' : 'Internal')}, {d.machine}, {ago(d.created_at)}</span></span><Status tone={TASK[d.status].tone}>{TASK[d.status].label}</Status></Link></li>)}</ul> : <Empty title="Belum ada deploy" />}
          </Load>
        </section>
      </div>
    </>
  );
}
