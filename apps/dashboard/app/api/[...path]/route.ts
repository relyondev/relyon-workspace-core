// The browser only talks to this origin, so the session cookie stays first-party.
export const dynamic = 'force-dynamic';

async function proxy(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const headers = new Headers();
  for (const name of ['content-type', 'cookie', 'x-workspace', 'idempotency-key']) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const res = await fetch(`${process.env.GATEWAY_URL ?? 'http://localhost:4100'}${url.pathname}${url.search}`, {
      method: req.method, headers, cache: 'no-store', // A terminal stream lives as long as its tab; everything else gets a limit.
      signal: url.pathname.endsWith('/stream') ? req.signal : AbortSignal.timeout(60_000),
      body: req.method === 'GET' ? undefined : await req.arrayBuffer(),
    });
    const out = new Headers({ 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' });
    for (const name of ['x-mtime', 'content-disposition']) {
      const value = res.headers.get(name);
      if (value) out.set(name, value);
    }
    for (const cookie of res.headers.getSetCookie()) out.append('set-cookie', cookie);
    return new Response(res.body, { status: res.status, headers: out });
  } catch {
    return Response.json({ error: { code: 'internal', message: 'Gateway tidak bisa dihubungi.', request_id: '-' } }, { status: 502 });
  }
}
export { proxy as GET, proxy as POST, proxy as PATCH, proxy as PUT, proxy as DELETE };
