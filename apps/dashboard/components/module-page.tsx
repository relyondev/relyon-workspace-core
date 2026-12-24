'use client';
import { Sessions } from './sessions';
import { Empty, ErrorText, Load, Status } from './ui';
import { api, useAction, useApi, type Module, type Session } from '@/lib/api';
import { MODULE, clock } from '@/lib/format';

export function ModuleToggle({ module, onDone }: { module: Module; onDone: () => void }) {
  const { busy, error, run } = useAction();
  if (module.status === 'not_installed') return null;
  const flip = async () => { if (await run(() => api(`/modules/${module.id}`, 'PATCH', { enabled: !module.enabled }))) onDone(); };
  return <div><button className="btn" disabled={busy} onClick={flip}>{module.enabled ? 'Matikan' : 'Nyalakan'}</button><ErrorText>{error}</ErrorText></div>;
}

const NEXT: Record<Module['status'], string> = {
  online: 'Modul merespons normal.', degraded: 'Modul merespons, tapi ada masalah.', offline: 'Modul tidak merespons. Menu ini tetap ada dan akan pulih sendiri saat modul hidup lagi.',
  disabled: 'Koneksi dimatikan dari sini. Data modul tidak dihapus.', not_installed: 'Belum ada koneksi ke modul ini.',
};

export function ModulePage({ menu, title, sessions = false }: { menu: Module['menu']; title: string; sessions?: boolean }) {
  const mods = useApi<{ modules: Module[] }>('/modules', 10_000);
  const list = useApi<{ sessions: Session[] }>('/sessions');
  const m = mods.data?.modules.find((x) => x.menu === menu);
  return (
    <>
      <h1 className="mb-5 pt-2">{title}</h1>
      <Load data={mods.data} error={mods.error} retry={mods.refresh}>
        {m ? (
          <section className="panel p-5">
            <div className="flex flex-wrap items-center justify-between gap-3"><h2>{m.provider}</h2><Status tone={MODULE[m.status].tone}>{MODULE[m.status].label}</Status></div>
            <p className="mt-3">{NEXT[m.status]}{m.message && ` ${m.message}.`}</p>
            <p className="mt-1 max-w-[65ch] text-soft">{m.note}</p>
            {m.checked_at && m.enabled && <p className="mt-1 text-sm text-soft">Dicek {clock(m.checked_at)}</p>}
            <div className="mt-4 flex flex-wrap gap-3 empty:hidden">
              {m.open_url && <a className="btn btn-main inline-flex items-center" href={m.open_url} target="_blank" rel="noreferrer">Buka {m.provider}</a>}
              <ModuleToggle module={m} onDone={mods.refresh} />
            </div>
          </section>
        ) : <Empty title="Modul belum punya manifest" />}
      </Load>
      {sessions && <section className="mt-8"><h2 className="mb-3">Sesi agent</h2><Load data={list.data} error={list.error} retry={list.refresh}><Sessions sessions={list.data?.sessions ?? []} /></Load></section>}
    </>
  );
}
