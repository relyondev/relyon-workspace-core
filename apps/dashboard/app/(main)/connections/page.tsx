'use client';
import { Empty, Load, Status } from '@/components/ui';
import { useApi, type Connection } from '@/lib/api';
import { CONNECTION, clock } from '@/lib/format';

const GROUPS: { group: Connection['group']; title: string; note: string }[] = [
  { group: 'token', title: 'Token layanan', note: 'Tersimpan di menu Secrets. Nilainya tidak ditampilkan di sini.' },
  { group: 'module', title: 'Memory', note: 'Dicek dari gateway tiap beberapa detik.' },
  { group: 'harness', title: 'Harness agent', note: 'Dilaporkan oleh bridge di server. Harness yang belum login tidak bisa menerima task.' },
  { group: 'machine', title: 'Machine', note: 'Dicek lewat SSH tiap menit.' },
];

export default function Connections() {
  const { data, error, refresh } = useApi<{ connections: Connection[] }>('/connections', 10_000);
  const all = data?.connections ?? [];
  const attention = all.filter((c) => c.status === 'disconnected' || c.status === 'degraded' || c.status === 'not_configured').length;
  return (
    <>
      <h1>Koneksi</h1>
      <p className="mb-5 mt-1 max-w-[65ch] text-soft">Koneksi yang putus atau belum diatur kelihatan di sini, tanpa nunggu task gagal.</p>
      <Load data={data} error={error} retry={refresh}>
        {all.length === 0 ? <Empty title="Belum ada koneksi yang bisa dicek" /> : (
          <>
            <p className="mb-6" role="status">{attention ? `${attention} koneksi perlu perhatian.` : 'Tidak ada koneksi yang putus atau belum diatur.'}</p>
            {GROUPS.map(({ group, title, note }) => {
              const rows = all.filter((c) => c.group === group);
              if (!rows.length) return null;
              return (
                <section key={group} className="mb-8">
                  <h2>{title}</h2>
                  <p className="mb-3 mt-1 text-sm text-soft">{note}</p>
                  <ul className="panel divide-y divide-line">
                    {rows.map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 p-4">
                        <div className="min-w-0 flex-1 basis-64">
                          <p className="break-words font-semibold">{c.name}</p>
                          {c.message && <p className="text-sm">{c.message}</p>}
                          {c.hint && <p className="text-sm text-soft">{c.hint}</p>}
                          {c.checked_at && <p className="text-sm text-soft">Dicek {clock(c.checked_at)}</p>}
                        </div>
                        <Status tone={CONNECTION[c.status].tone}>{CONNECTION[c.status].label}</Status>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </>
        )}
      </Load>
    </>
  );
}
