'use client';
import { useState } from 'react';
import { ErrorText } from '@/components/ui';
import { api, useAction } from '@/lib/api';

export default function Login() {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(await run(() => api('/auth/login', 'POST', { password })))) return;
    const next = new URLSearchParams(location.search).get('next') ?? '/';
    // Only same-site paths, so a crafted link cannot send Mike elsewhere after login.
    location.replace(/^\/(?![/\\])/.test(next) ? next : '/');
  };
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 p-6">
      <h1>Masuk ke Workspace</h1>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label htmlFor="pw" className="font-semibold">Password</label>
        <input id="pw" className="field" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <button className="btn btn-main" disabled={busy}>{busy ? 'Memeriksa…' : 'Masuk'}</button>
      </form>
    </main>
  );
}
