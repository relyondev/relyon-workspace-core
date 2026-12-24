'use client';
import { useState } from 'react';
import { Empty, ErrorText, Load } from '@/components/ui';
import { api, useAction, useApi, type Client, type Scope } from '@/lib/api';
import { ago } from '@/lib/format';

const ROLES: { id: string; label: string; hint: string; scopes: Scope[] }[] = [
  { id: 'agent', label: 'Agent', hint: 'Task, machine, Library, memory bersama, halaman Note yang lo buka, dan minta izin secret', scopes: ['tasks:read', 'tasks:write', 'modules:read', 'activity:read', 'machines:read', 'secrets:request', 'library:read', 'memory:read', 'memory:write', 'note:read'] },
  { id: 'harness', label: 'Harness web', hint: 'Bikin dan baca task, lihat modul dan aktivitas', scopes: ['tasks:read', 'tasks:write', 'modules:read', 'activity:read', 'library:read'] },
  { id: 'worker', label: 'Worker', hint: 'Ambil dan kerjakan task', scopes: ['tasks:read', 'tasks:work'] },
  { id: 'reader', label: 'Baca saja', hint: 'Lihat task dan modul', scopes: ['tasks:read', 'modules:read'] },
];

export default function Access() {
  const { data, error, refresh } = useApi<{ clients: Client[] }>('/clients', 10_000);
  const [name, setName] = useState('');
  const [role, setRole] = useState('agent');
  const [token, setToken] = useState<{ name: string; value: string }>();
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const form = useAction();
  const row = useAction();

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    await form.run(async () => {
      const res = await api<{ client: Client; token: string }>('/clients', 'POST', { name: name.trim(), scopes: ROLES.find((r) => r.id === role)!.scopes });
      setToken({ name: res.client.name, value: res.token }); setCopied(false); setName('');
      await refresh();
    });
  };
  const copy = () => form.run(async () => {
    try { await navigator.clipboard.writeText(token!.value); setCopied(true); } catch { throw new Error('Browser menolak menyalin. Salin manual dari teks di atas.'); }
  });

  return (
    <>
      <h1>Akses harness</h1>
      <p className="mb-5 mt-1 max-w-[65ch] text-soft">Satu token untuk satu harness. Alamat MCP-nya <code>/mcp</code> di gateway.</p>
      <div className="grid items-start gap-8 md:grid-cols-2">
        <section>
          <h2 className="mb-3">Tambah akses</h2>
          <form onSubmit={create} className="panel flex flex-col gap-4 p-5">
            <div><label htmlFor="name" className="mb-1 block font-semibold">Nama</label><input id="name" className="field" placeholder="claude-code" autoCapitalize="none" autoCorrect="off" pattern="[a-z0-9\-]{2,40}" title="Huruf kecil, angka, dan tanda hubung" required value={name} onChange={(e) => setName(e.target.value)} /></div>
            <fieldset className="flex flex-col gap-1"><legend className="mb-1 font-semibold">Peran</legend>
              {ROLES.map((r) => <label key={r.id} className="flex min-h-11 items-start gap-3 py-1.5"><input type="radio" name="role" className="mt-1 size-5 accent-accent" checked={role === r.id} onChange={() => setRole(r.id)} /><span>{r.label}<span className="block text-sm text-soft">{r.hint}</span></span></label>)}
            </fieldset>
            <ErrorText>{form.error}</ErrorText>
            <button className="btn btn-main" disabled={form.busy}>Buat token</button>
          </form>
          {token && <div role="status" className="panel mt-4 p-5"><p className="font-semibold">Token {token.name}</p><p className="mt-1 text-soft">Cuma tampil sekali. Simpan sekarang.</p><code className="mt-3 block break-all rounded-md bg-page p-3 text-sm">{token.value}</code><div className="mt-4 flex gap-3"><button className="btn" onClick={copy}>{copied ? 'Tersalin' : 'Salin'}</button><button className="btn" onClick={() => setToken(undefined)}>Sudah disimpan</button></div></div>}
        </section>
        <section>
          <h2 className="mb-3">Yang punya akses</h2>
          <Load data={data} error={error} retry={refresh}>
            {data?.clients.length ? <ul className="panel divide-y divide-line">{data.clients.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0"><p className="wrap-any font-semibold">{c.name}</p><p className="text-sm text-soft">{c.last_used_at ? `Dipakai ${ago(c.last_used_at)}` : 'Belum pernah dipakai'}</p></div>
                {confirm === c.id
                  ? <div className="flex gap-2"><button className="btn text-bad!" disabled={row.busy} onClick={async () => { if (await row.run(() => api(`/clients/${c.id}`, 'DELETE'))) { setConfirm(undefined); void refresh(); } }}>Ya, cabut</button><button className="btn" onClick={() => setConfirm(undefined)}>Batal</button></div>
                  : <button className="btn" onClick={() => setConfirm(c.id)}>Cabut</button>}
              </li>))}</ul> : <Empty title="Belum ada harness">Buat token pertama untuk menghubungkan agent.</Empty>}
            <ErrorText>{row.error}</ErrorText>
          </Load>
          <button className="btn mt-8" onClick={() => row.run(async () => { await api('/auth/logout', 'POST'); location.replace('/login'); })}>Keluar dari Workspace</button>
        </section>
      </div>
    </>
  );
}
