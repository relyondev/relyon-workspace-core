// Helper REST untuk gateway uji. Password pemilik uji dibaca dari ~/uji/uji.env dan tidak pernah dicetak.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const dir = process.env.UJI_DIR ?? `${homedir()}/uji`;
const base = process.env.UJI_URL ?? 'http://127.0.0.1:4199';
const env = Object.fromEntries(readFileSync(`${dir}/uji.env`, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
let cookie = '';

export async function login() {
  const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: env.OWNER_PASSWORD }), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`login uji gagal: HTTP ${res.status}`);
  cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

export async function c(method, path, body) {
  if (!cookie) await login();
  const res = await fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-workspace': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${data?.error?.message ?? ''}`.trim());
  return data;
}
