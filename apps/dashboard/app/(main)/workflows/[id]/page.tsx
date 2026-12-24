'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Confirm } from '@/components/confirm';
import { AGENT_NAMES } from '@/components/tasks';
import { ErrorText, Load, Status } from '@/components/ui';
import { WorkflowCanvas } from '@/components/workflow-canvas';
import { api, useAction, useApi, type Workflow, type WorkflowRun, type WorkflowStep, type WorkflowVersion } from '@/lib/api';
import { FLOW, STEP, TASK, clock } from '@/lib/format';

const MAX_STEPS = 20;
type Draft = { name: string; description: string; steps: WorkflowStep[] };
const newId = () => `s${crypto.randomUUID().slice(0, 6)}`;
/** Langkah ini dan semua yang ada di bawahnya. */
function branch(steps: WorkflowStep[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew;) { grew = false; for (const s of steps) if (s.parent && out.has(s.parent) && !out.has(s.id)) { out.add(s.id); grew = true; } }
  return out;
}

function Runs({ runs, onChange }: { runs: WorkflowRun[]; onChange: () => void }) {
  const [view, setView] = useState<string>();
  const { busy, error, run } = useAction();
  const shown = runs.find((r) => r.id === view) ?? runs[0];
  if (!shown) return <p className="text-sm text-soft">Belum pernah dijalankan.</p>;
  const act = async (fn: () => Promise<unknown>) => { if (await run(fn)) onChange(); };
  return (
    <div className="flex flex-col gap-3">
      {runs.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Run sebelumnya">
          {runs.map((r) => <button key={r.id} className="btn" aria-pressed={r.id === shown.id} onClick={() => setView(r.id)}>{clock(r.started_at)}</button>)}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-soft">Versi {shown.version}, dimulai {shown.by}, {clock(shown.started_at)}{shown.finished_at && `, selesai ${clock(shown.finished_at)}`}</p>
        <Status tone={FLOW[shown.status].tone}>{FLOW[shown.status].label}</Status>
      </div>
      <ol className="divide-y divide-line border-y border-line">
        {shown.steps.map((s, i) => (
          <li key={s.step_id} className="py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="wrap-any font-semibold">{i + 1}. {s.title}</span>
              <Status tone={s.task_status === 'blocked' ? TASK.blocked.tone : STEP[s.status].tone}>{s.task_status === 'blocked' ? TASK.blocked.label : STEP[s.status].label}</Status>
            </div>
            {s.detail && <p className="wrap-any mt-1 whitespace-pre-line text-sm text-soft">{s.detail}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-3">
              {s.task_id && <Link className="text-sm text-accent underline underline-offset-4" href={`/tasks/${s.task_id}`}>Lihat task</Link>}
              {(s.status === 'failed' || s.status === 'cancelled') && shown.status !== 'cancelled' && <button className="btn" disabled={busy} onClick={() => act(() => api(`/workflow-runs/${shown.id}/steps/${s.step_id}/retry`, 'POST'))}>Coba lagi</button>}
            </div>
          </li>
        ))}
      </ol>
      {shown.status === 'running' && <div><Confirm label="Batalkan run" sure="Ya, batalkan" action={async () => { await api(`/workflow-runs/${shown.id}/cancel`, 'POST', {}); onChange(); }} /></div>}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

export default function WorkflowEditor() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const wf = useApi<Workflow>(`/workflows/${id}`, 30_000);
  const runs = useApi<{ runs: WorkflowRun[] }>(`/workflows/${id}/runs`, 3000);
  const versions = useApi<{ versions: WorkflowVersion[] }>(`/workflows/${id}/versions`, 30_000);
  const [draft, setDraft] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [history, setHistory] = useState(false);
  const save = useAction();
  const act = useAction();

  // Draft mengikuti server selama belum ada perubahan di layar ini.
  useEffect(() => {
    const w = wf.data;
    if (!w || dirty) return;
    setDraft({ name: w.name, description: w.description, steps: w.steps });
    setSelected((cur) => (cur && w.steps.some((s) => s.id === cur) ? cur : (w.steps[0]?.id ?? null)));
  }, [wf.data, dirty]);

  const change = (fn: (d: Draft) => Draft) => { setDraft((d) => (d ? fn(d) : d)); setDirty(true); };
  const patch = (sid: string, p: Partial<WorkflowStep>) => change((d) => ({ ...d, steps: d.steps.map((s) => (s.id === sid ? { ...s, ...p } : s)) }));
  const addAfter = (sid: string) => { const nid = newId(); change((d) => ({ ...d, steps: [...d.steps, { id: nid, title: 'Langkah baru', body: '', agent: null, parent: sid }] })); setSelected(nid); };
  const remove = (sid: string) => {
    if (!draft) return;
    const gone = branch(draft.steps, sid);
    setSelected(draft.steps.find((s) => s.id === sid)?.parent ?? null);
    change((d) => ({ ...d, steps: d.steps.filter((s) => !gone.has(s.id)) }));
  };
  const reload = () => { void wf.refresh(); void runs.refresh(); void versions.refresh(); };
  const saveNow = async () => {
    if (!draft || !wf.data) return;
    const ok = await save.run(async () => {
      await api<Workflow>(`/workflows/${id}`, 'PUT', { ...draft, project: wf.data!.project, note });
      await wf.refresh(); // ambil data baru dulu, baru lepas tanda "belum disimpan"
    });
    if (ok) { setDirty(false); setNote(''); void versions.refresh(); }
  };

  const step = draft?.steps.find((s) => s.id === selected);
  const latest = runs.data?.runs[0];
  const status = !dirty && latest ? new Map(latest.steps.map((s) => [s.step_id, s.status] as const)) : undefined;
  const count = (sid: string) => (draft ? branch(draft.steps, sid).size : 0);

  return (
    <Load data={wf.data && draft} error={wf.error} retry={wf.refresh}>
      {wf.data && draft && (
        <div className="flex flex-col gap-6">
          <header className="flex flex-col gap-3">
            <Link className="text-sm text-accent underline underline-offset-4" href="/workflows">Semua alur</Link>
            <label className="sr-only" htmlFor="wf-name">Nama alur</label>
            <input id="wf-name" className="field text-xl font-light" maxLength={60} value={draft.name} onChange={(e) => change((d) => ({ ...d, name: e.target.value }))} />
            <label className="sr-only" htmlFor="wf-desc">Deskripsi</label>
            <input id="wf-desc" className="field" maxLength={500} placeholder="Deskripsi singkat, boleh kosong" value={draft.description} onChange={(e) => change((d) => ({ ...d, description: e.target.value }))} />
            <p className="text-sm text-soft" role="status">Versi {wf.data.version}. {dirty ? 'Ada perubahan yang belum disimpan.' : 'Tersimpan.'}</p>
          </header>

          <WorkflowCanvas steps={draft.steps} selected={selected} onSelect={setSelected} status={status} />

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="panel flex flex-col gap-4 p-5" aria-label="Langkah terpilih">
              {step ? (
                <>
                  <h2>Langkah terpilih</h2>
                  <label className="font-semibold">Judul<input className="field mt-1 font-normal" maxLength={80} value={step.title} onChange={(e) => patch(step.id, { title: e.target.value })} /></label>
                  <label className="font-semibold">Perintah untuk agent<textarea className="field mt-1 min-h-28 font-normal" maxLength={20000} placeholder="Apa yang harus dikerjakan. Hasil langkah sebelumnya ditambahkan otomatis." value={step.body} onChange={(e) => patch(step.id, { body: e.target.value })} /></label>
                  <label className="font-semibold">Agent
                    <select className="field mt-1 font-normal" value={step.agent ?? ''} onChange={(e) => patch(step.id, { agent: (e.target.value || null) as WorkflowStep['agent'] })}>
                      <option value="">Agent yang siap</option>{Object.entries(AGENT_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="btn" disabled={draft.steps.length >= MAX_STEPS} onClick={() => addAfter(step.id)}>Tambah langkah setelah ini</button>
                    {step.parent !== null && <Confirm label="Hapus langkah" sure={count(step.id) > 1 ? `Hapus ${count(step.id)} langkah` : 'Hapus langkah ini'} action={async () => remove(step.id)} />}
                  </div>
                  {step.parent === null && <p className="text-sm text-soft">Langkah awal tidak bisa dihapus. Satu alur selalu punya tepat satu langkah awal.</p>}
                  {draft.steps.length >= MAX_STEPS && <p className="text-sm text-soft">Satu alur maksimal {MAX_STEPS} langkah.</p>}
                </>
              ) : <p className="text-soft">Pilih satu langkah di kanvas untuk mengubahnya.</p>}
            </section>

            <section className="panel flex flex-col gap-4 p-5" aria-label="Simpan dan jalankan">
              <h2>Simpan dan jalankan</h2>
              <label className="font-semibold">Catatan versi <span className="font-normal text-soft">boleh kosong</span><input className="field mt-1 font-normal" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></label>
              <div className="flex flex-wrap items-center gap-2">
                <button className="btn btn-main" disabled={!dirty || save.busy} onClick={saveNow}>{save.busy ? 'Menyimpan…' : 'Simpan'}</button>
                {dirty && <button className="btn" disabled={save.busy} onClick={() => { setDirty(false); setNote(''); save.run(async () => undefined); }}>Buang perubahan</button>}
                <button className="btn" disabled={dirty || act.busy} title={dirty ? 'Simpan dulu, karena yang dijalankan adalah versi tersimpan' : undefined} onClick={async () => { if (await act.run(() => api(`/workflows/${id}/runs`, 'POST'))) reload(); }}>Jalankan</button>
                <button className="btn" aria-expanded={history} onClick={() => setHistory(!history)}>Riwayat versi</button>
              </div>
              {dirty && <p className="text-sm text-soft">Yang dijalankan adalah versi tersimpan, jadi simpan dulu.</p>}
              <ErrorText>{save.error ?? act.error}</ErrorText>
              {history && (
                <ul className="divide-y divide-line border-y border-line">
                  {versions.data?.versions.map((v) => (
                    <li key={v.version} className="flex flex-wrap items-center justify-between gap-2 py-3">
                      <span className="min-w-0 text-sm"><span className="font-semibold">v{v.version}</span>, {clock(v.created_at)}, {v.by}, {v.step_count} langkah{v.note && <span className="wrap-any text-soft">. {v.note}</span>}</span>
                      {v.version === wf.data!.version ? <span className="text-sm text-soft">Versi sekarang</span> : <button className="btn" disabled={dirty || act.busy} onClick={async () => { if (await act.run(() => api(`/workflows/${id}/versions/${v.version}/restore`, 'POST'))) reload(); }}>Pulihkan</button>}
                    </li>
                  )) ?? <li className="py-3 text-sm text-soft">Memuat…</li>}
                </ul>
              )}
            </section>
          </div>

          <section aria-label="Run" className="panel flex flex-col gap-4 p-5">
            <h2>Run</h2>
            <Load data={runs.data} error={runs.error} retry={runs.refresh}>{runs.data && <Runs runs={runs.data.runs} onChange={reload} />}</Load>
          </section>

          <div><Confirm label="Hapus alur" sure="Ya, hapus alur ini" action={async () => { await api(`/workflows/${id}`, 'DELETE'); router.push('/workflows'); }} /></div>
        </div>
      )}
    </Load>
  );
}
