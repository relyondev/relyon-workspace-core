'use client';
import { ModuleToggle } from '@/components/module-page';
import { Load, Status } from '@/components/ui';
import { useApi, type Module } from '@/lib/api';
import { MODULE } from '@/lib/format';

const MENU: Record<Module['menu'], string> = { ide: 'IDE', memory: 'Memory', note: 'Note', 'agent-os': 'Agent OS', 'agent-worker': 'Agent Worker' };

export default function Modules() {
  const { data, error, refresh } = useApi<{ modules: Module[] }>('/modules');
  return (
    <>
      <h1>Modul</h1>
      <p className="mb-5 mt-1 text-soft">Mematikan modul cuma memutus koneksi. Datanya tetap ada.</p>
      <Load data={data} error={error} retry={refresh}>
        <ul className="panel divide-y divide-line">
          {data?.modules.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 p-4">
              <div className="min-w-0 flex-1 basis-64"><p className="font-semibold">{m.provider} <span className="font-normal text-soft">untuk {MENU[m.menu]}</span></p>
                <p className="text-sm text-soft">{m.version ? `Versi ${m.version}. ` : ''}{m.capabilities.join(', ')}</p>{m.message && <p className="text-sm">{m.message}</p>}</div>
              <Status tone={MODULE[m.status].tone}>{MODULE[m.status].label}</Status>
              <ModuleToggle module={m} onDone={refresh} />
            </li>
          ))}
        </ul>
      </Load>
    </>
  );
}
