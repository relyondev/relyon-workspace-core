import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { createActivity } from './activity.js';
import { SCOPES, allows, createAuth, type Actor, type Scope } from './auth.js';
import { blueprintRows, buildBlueprint } from './blueprint.js';
import { BRAIN_ROOTS, createBrain } from './brain.js';
import { judgeConnections } from './connections.js';
import type { Db } from './db.js';
import { createDrift } from './drift.js';
import { AppError } from './errors.js';
import { buildGraph, findFacts } from './knowledge.js';
import { createLibrary } from './library.js';
import { MAX_FILE, createMachines } from './machines.js';
import { handleMcp } from './mcp.js';
import { createMemory } from './memory.js';
import { createModules, type Manifest } from './modules.js';
import { createDeployments, reviewCompose } from './deployments.js';
import { NOTE_KINDS, PROJECT_TAG, createNotes } from './notes.js';
import { NOTIFY_KINDS, createNotify } from './notify.js';
import { createPages } from './pages.js';
import { createReviews, type Exec } from './reviews.js';
import { createRuntime } from './runtime.js';
import { createSchedules } from './schedules.js';
import { AGENTS, STATUSES, createTasks } from './tasks.js';
import { CONTAINER, createTerminals } from './terminals.js';
import { USAGE_HARNESSES, createUsage } from './usage.js';
import { KINDS, createVault } from './vault.js';
import { createWizard } from './wizard.js';
import { MAX_STEPS } from './workflow-graph.js';
import { createWorkflows } from './workflows.js';

type Env = { Variables: { requestId: string; actor: Actor } };
const COOKIE = 'ws_session';

/** `reviewExec` hanya dipakai tes, untuk menjalankan git di folder sementara tanpa SSH. */
export function createApp(opts: { db: Db; ownerPassword: string; secretsKey: Buffer; secureCookie: boolean; libraryDir: string; manifests: Manifest[]; env?: NodeJS.ProcessEnv; reviewExec?: Exec }) {
  const { db } = opts;
  const log = createActivity(db);
  const auth = createAuth(db, opts.ownerPassword);
  const tasks = createTasks(db, log);
  const modules = createModules(db, opts.manifests, opts.env);
  const runtime = createRuntime(db);
  const vault = createVault(db, opts.secretsKey, log);
  const machines = createMachines(db, vault, log);
  const terminals = createTerminals(db, machines, log);
  const deployments = createDeployments(db, tasks, log);
  const library = createLibrary(opts.libraryDir);
  const memory = createMemory({ baseUrl: (opts.env ?? process.env).HINDSIGHT_URL }, log);
  const notify = createNotify(db, vault, log, { publicUrl: (opts.env ?? process.env).PUBLIC_URL, api: (opts.env ?? process.env).TELEGRAM_API || undefined });
  const pages = createPages(db, vault, log, { baseUrl: (opts.env ?? process.env).NOTE_OPEN_URL });
  const notes = createNotes(db, memory, log, (opts.env ?? process.env).MEMORY_BANK || undefined);
  const schedules = createSchedules(db, tasks, machines, log);
  const workflows = createWorkflows(db, tasks, log);
  const usage = createUsage(db);
  const drift = createDrift(db, tasks, log);
  const wizard = createWizard(db, tasks, workflows, log);
  // Agent dan bridge jalan di machine pertama, jadi review membaca git di sana.
  const reviewExec: Exec = opts.reviewExec ?? (async (command, execOpts) => {
    const m = (await db.query<{ id: string }>('select id from machines order by created_at limit 1')).rows[0];
    if (!m) throw new AppError('conflict', 'Belum ada Machine, jadi perubahan agent tidak bisa dibaca.');
    return machines.exec(m.id, command, execOpts);
  });
  const reviews = createReviews(db, tasks, log, reviewExec, { root: (opts.env ?? process.env).AGENT_WORKSPACE });
  const brain = createBrain(reviewExec, log, { root: (opts.env ?? process.env).AGENT_WORKSPACE });
  const app = new Hono<Env>();

  app.use(async (c, next) => {
    c.set('requestId', randomUUID());
    await next();
    c.header('x-request-id', c.get('requestId'));
    c.header('cache-control', 'no-store');
  });

  const fail = (c: Context<Env>, err: AppError) =>
    c.json({ error: { code: err.code, message: err.message, request_id: c.get('requestId') } }, err.status);

  // Counts the real bytes too, so a chunked body without content-length cannot slip past.
  const tooBig = () => { throw new AppError('bad_request', 'Ukuran data melebihi batas.'); };
  const small = bodyLimit({ maxSize: 1024 * 1024, onError: tooBig });
  const upload = bodyLimit({ maxSize: MAX_FILE, onError: tooBig });
  // Large uploads are only for the owner, so an anonymous request never gets the bigger limit.
  app.use((c, next) => (c.req.method === 'PUT' && c.req.path.endsWith('/files/content') && getCookie(c, COOKIE) ? upload : small)(c, next));

  app.onError((err, c) => {
    if (err instanceof AppError) return fail(c, err);
    console.error(c.get('requestId'), err);
    return fail(c, new AppError('internal', 'Gateway mengalami error internal.'));
  });
  app.notFound((c) => fail(c, new AppError('not_found', 'Endpoint tidak ditemukan.')));

  async function body<T extends z.ZodType>(c: Context<Env>, schema: T, empty?: unknown): Promise<z.infer<T>> {
    const parsed = schema.safeParse(await c.req.json().catch(() => empty));
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    throw new AppError('bad_request', `Input tidak valid${issue?.path.length ? ` pada ${issue.path.join('.')}` : ''}: ${issue?.message ?? 'body harus JSON'}`);
  }
  const uuid = (c: Context<Env>) => {
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) throw new AppError('not_found', 'ID tidak ditemukan.');
    return id.data;
  };
  const query = <T extends z.ZodType>(c: Context<Env>, schema: T): z.infer<T> => {
    const parsed = schema.safeParse(c.req.query());
    if (!parsed.success) throw new AppError('bad_request', 'Parameter query tidak valid.');
    return parsed.data;
  };

  async function need(c: Context<Env>, scope: Scope): Promise<Actor> {
    const actor = c.get('actor');
    if (allows(actor, scope)) return actor;
    await log.write({ actor: actor.name, action: `${c.req.method} ${c.req.path}`, detail: `Butuh scope ${scope}`, outcome: 'denied' });
    throw new AppError('forbidden', `Token ini tidak punya scope ${scope}.`);
  }
  async function owner(c: Context<Env>): Promise<Actor> {
    const actor = c.get('actor');
    if (actor.kind === 'owner') return actor;
    await log.write({ actor: actor.name, action: `${c.req.method} ${c.req.path}`, detail: 'Hanya untuk pemilik', outcome: 'denied' });
    throw new AppError('forbidden', 'Aksi ini hanya untuk pemilik workspace.');
  }
  async function worker(c: Context<Env>): Promise<string> {
    const actor = await need(c, 'tasks:work');
    if (actor.kind !== 'client') throw new AppError('forbidden', 'Endpoint ini hanya untuk worker.');
    return actor.name;
  }

  app.get('/health', async (c) => {
    await db.query('select 1');
    return c.json({ ok: true });
  });

  app.post('/api/v1/auth/login', async (c) => {
    const { password } = await body(c, z.object({ password: z.string().min(1).max(500) }));
    let token: string;
    try {
      token = await auth.login(password);
    } catch (err) {
      await log.write({ actor: 'tidak dikenal', action: 'auth.login', outcome: 'denied' });
      throw err;
    }
    setCookie(c, COOKIE, token, { httpOnly: true, secure: opts.secureCookie, sameSite: 'Strict', path: '/', maxAge: 30 * 86400 });
    await log.write({ actor: 'mike', action: 'auth.login' });
    return c.json({ actor: { kind: 'owner', name: 'mike' } });
  });

  const authenticate = async (c: Context<Env>, next: () => Promise<void>) => {
    const bearer = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
    if (bearer) {
      const actor = await auth.fromToken(bearer);
      if (!actor) throw new AppError('unauthorized', 'Token tidak berlaku.');
      c.set('actor', actor);
      return next();
    }
    const session = getCookie(c, COOKIE);
    const actor = session ? await auth.fromSession(session) : null;
    if (!actor) throw new AppError('unauthorized', 'Silakan login.');
    // A custom header cannot be sent cross-site without CORS, which this API never grants.
    if (c.req.method !== 'GET' && c.req.header('x-workspace') !== '1') throw new AppError('forbidden', 'Header x-workspace wajib ada.');
    c.set('actor', actor);
    return next();
  };
  app.use('/api/v1/*', authenticate);

  app.get('/api/v1/auth/me', (c) => {
    const actor = c.get('actor');
    return c.json({ actor: { kind: actor.kind, name: actor.name } });
  });
  app.post('/api/v1/auth/logout', async (c) => {
    const session = getCookie(c, COOKIE);
    if (session) await auth.logout(session);
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/api/v1/overview', async (c) => {
    await need(c, 'tasks:read');
    const [counts, blocked, running, mods, sessions] = await Promise.all([
      tasks.counts(), tasks.list('blocked', 20), tasks.list('running', 20), modules.list(), runtime.list(),
    ]);
    return c.json({ counts, blocked, running, modules: mods, sessions });
  });

  const project = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,59}$/, 'pakai huruf kecil, angka, dan tanda hubung');
  app.get('/api/v1/tasks', async (c) => {
    await need(c, 'tasks:read');
    const q = query(c, z.object({ status: z.enum(STATUSES).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }));
    return c.json({ tasks: await tasks.list(q.status, q.limit) });
  });
  app.post('/api/v1/tasks', async (c) => {
    const actor = await need(c, 'tasks:write');
    const input = await body(c, z.object({ title: z.string().trim().min(1).max(200), body: z.string().max(20000).optional(), project: z.string().trim().min(1).max(100).optional(), agent: z.enum(AGENTS).optional(), review: z.boolean().optional() }));
    if (input.review && !/^[a-z0-9][a-z0-9-]{0,59}$/.test(input.project ?? '')) throw new AppError('bad_request', 'Review butuh project yang valid, supaya jelas perubahan siapa yang direview.');
    const { task, created } = await tasks.create(input, actor.name, c.req.header('idempotency-key')?.slice(0, 200));
    return c.json(task, created ? 201 : 200);
  });
  app.get('/api/v1/tasks/:id', async (c) => { await need(c, 'tasks:read'); return c.json(await tasks.get(uuid(c))); });
  app.get('/api/v1/tasks/:id/messages', async (c) => { await need(c, 'tasks:read'); return c.json({ messages: await tasks.messages(uuid(c)) }); });
  app.get('/api/v1/chats', async (c) => { await need(c, 'tasks:read'); return c.json({ chats: await tasks.chats(query(c, z.object({ agent: z.enum(AGENTS).optional() })).agent) }); });
  // Satu pesan ke beberapa agent menjadi satu task per agent, jadi tiap balasan punya percakapannya sendiri.
  app.post('/api/v1/chats', async (c) => {
    const a = await owner(c);
    const input = await body(c, z.object({ text: z.string().trim().min(1).max(20000), agents: z.array(z.enum(AGENTS)).min(1).max(20), project: project.optional() }));
    const line = input.text.split('\n')[0]!.trim();
    const title = line.length > 80 ? `${line.slice(0, 79)}…` : line;
    const group = randomUUID();
    const key = c.req.header('idempotency-key')?.slice(0, 150);
    const made = [];
    for (const agent of new Set(input.agents)) made.push((await tasks.create({ title, body: title === input.text ? '' : input.text, project: input.project, agent, group_id: group }, a.name, key && `${key}:${agent}`)).task);
    return c.json({ tasks: made }, 201);
  });
  // Review perubahan: hanya pemilik, karena diff bisa berisi isi file project.
  app.get('/api/v1/tasks/:id/review', async (c) => { await owner(c); return c.json(await reviews.get(uuid(c))); });
  app.get('/api/v1/tasks/:id/review/diff', async (c) => { await owner(c); return c.json(await reviews.diff(uuid(c), query(c, z.object({ file: z.string().min(1).max(1000) })).file)); });
  app.post('/api/v1/tasks/:id/review/approve', async (c) => { const a = await owner(c); return c.json(await reviews.approve(uuid(c), a.name)); });
  app.post('/api/v1/tasks/:id/review/reject', async (c) => { const a = await owner(c); return c.json(await reviews.reject(uuid(c), (await body(c, z.object({ note: z.string().trim().max(1000).default('') }), {})).note, a.name)); });
  app.post('/api/v1/tasks/:id/review/revision', async (c) => { const a = await owner(c); return c.json(await reviews.revise(uuid(c), (await body(c, z.object({ note: z.string().trim().min(3).max(5000) }))).note, a.name)); });
  app.post('/api/v1/tasks/:id/cancel', async (c) => { const a = await need(c, 'tasks:write'); return c.json(await tasks.cancel(uuid(c), a.name)); });
  app.post('/api/v1/tasks/:id/retry', async (c) => { const a = await need(c, 'tasks:write'); return c.json(await tasks.retry(uuid(c), a.name)); });
  // Agents ask, Mike answers. A client token cannot approve its own request.
  app.post('/api/v1/tasks/:id/respond', async (c) => {
    const a = await owner(c);
    const { answer } = await body(c, z.object({ answer: z.string().trim().min(1).max(5000) }));
    return c.json(await tasks.respond(uuid(c), answer, a.name));
  });
  app.post('/api/v1/tasks/:id/follow-up', async (c) => {
    const a = await owner(c);
    const { text } = await body(c, z.object({ text: z.string().trim().min(1).max(20000) }));
    return c.json(await tasks.followUp(uuid(c), text, a.name));
  });
  app.post('/api/v1/tasks/:id/report', async (c) => {
    const name = await worker(c);
    const text = z.string().trim().min(1).max(50000);
    const report = await body(c, z.discriminatedUnion('status', [
      z.object({ status: z.literal('blocked'), question: text }),
      z.object({ status: z.literal('completed'), result: text, agent: z.enum(AGENTS).optional() }),
      z.object({ status: z.literal('failed'), error: text }),
    ]));
    const task = await tasks.report(uuid(c), name, report);
    // Di belakang layar: laporan agent tidak menunggu Hindsight.
    if (report.status === 'completed') void notes.fromTask(task, report.agent ?? task.agent ?? name).catch((err) => console.error(c.get('requestId'), err));
    return c.json(task);
  });

  app.post('/api/v1/worker/claim', async (c) => {
    const name = await worker(c);
    const want = await body(c, z.object({ agents: z.array(z.enum(AGENTS)).min(1).optional(), resume_only: z.boolean().optional() }), {});
    const task = await tasks.claim(name, want.agents, want.resume_only);
    // Memory bersama dan halaman Note. Keduanya punya batas waktu sendiri, dan kegagalannya tidak menahan task.
    const parts = task && !task.answer ? await Promise.all([notes.brief(task).catch(() => null), pages.brief(task).catch(() => null)]) : [];
    return c.json({ task, memory: parts.filter(Boolean).join('\n\n') || null });
  });
  app.post('/api/v1/worker/heartbeat', async (c) => {
    const name = await worker(c);
    await runtime.heartbeat(name, await body(c, z.object({
      id: z.string().min(1).max(100), harness: z.string().min(1).max(50), state: z.enum(['working', 'blocked', 'idle']),
      task_id: z.uuid().nullish(), last_output: z.string().max(10000).optional(),
    })));
    return c.json({ ok: true });
  });
  app.get('/api/v1/sessions', async (c) => { await need(c, 'tasks:read'); return c.json({ sessions: await runtime.list() }); });

  app.get('/api/v1/modules', async (c) => { await need(c, 'modules:read'); return c.json({ modules: await modules.list() }); });
  app.patch('/api/v1/modules/:id', async (c) => {
    const a = await owner(c);
    const { enabled } = await body(c, z.object({ enabled: z.boolean() }));
    const mod = await modules.setEnabled(c.req.param('id'), enabled);
    await log.write({ actor: a.name, action: enabled ? 'module.enable' : 'module.disable', target: mod.id, detail: mod.provider });
    return c.json(mod);
  });

  // Hanya pemilik: daftar ini memuat nama secret dan status machine. Nilai secret tidak pernah dibaca.
  app.get('/api/v1/connections', async (c) => {
    await owner(c);
    const [secrets, mods, sessions, hosts] = await Promise.all([vault.list(), modules.list(), runtime.list(), machines.list()]);
    return c.json({ connections: judgeConnections({ secrets, modules: mods, sessions, machines: hosts }) });
  });

  // Blueprint: peta dari data yang sudah tercatat. Hanya pemilik, karena memuat nama client, project, dan machine.
  app.get('/api/v1/blueprint', async (c) => {
    await owner(c);
    const [secrets, mods, sessions, hosts, telegram, rows] = await Promise.all([vault.list(), modules.list(), runtime.list(), machines.list(), notify.status(), blueprintRows(db)]);
    return c.json(buildBlueprint({ ...rows, connections: judgeConnections({ secrets, modules: mods, sessions, machines: hosts }), modules: mods, sessions, telegram }));
  });

  // Memory bersama: client dengan scope memory hanya melihat catatan yang lolos aturan simpan.
  const noteProject = z.string().regex(PROJECT_TAG, 'pakai huruf kecil, angka, dan tanda hubung');
  app.get('/api/v1/memory/notes', async (c) => {
    await need(c, 'memory:read');
    const q = query(c, z.object({ q: z.string().trim().min(2).max(500), project: noteProject.optional() }));
    return c.json({ notes: await notes.find(q.q, q.project) });
  });
  app.post('/api/v1/memory/notes', async (c) => {
    const a = await need(c, 'memory:write');
    return c.json(await notes.save(await body(c, z.object({ project: noteProject, kind: z.enum(NOTE_KINDS), text: z.string().max(5000) })), a.name), 201);
  });
  app.get('/api/v1/memory/saves', async (c) => { await owner(c); return c.json({ saves: await notes.list() }); });
  app.delete('/api/v1/memory/saves/:id', async (c) => { const a = await owner(c); await notes.remove(uuid(c), a.name); return c.json({ ok: true }); });

  // Notifikasi HP lewat Telegram: satu arah, dan hanya pemilik yang mengatur tujuannya.
  app.get('/api/v1/notify', async (c) => { await owner(c); return c.json(await notify.status()); });
  app.post('/api/v1/notify/pair', async (c) => { await owner(c); return c.json(await notify.start()); });
  app.post('/api/v1/notify/pair/check', async (c) => { const a = await owner(c); return c.json(await notify.confirm(a.name)); });
  app.post('/api/v1/notify/test', async (c) => { await owner(c); return c.json(await notify.test()); });
  app.patch('/api/v1/notify', async (c) => { const a = await owner(c); return c.json(await notify.kinds((await body(c, z.object({ kinds: z.array(z.enum(NOTIFY_KINDS)).max(10) }))).kinds, a.name)); });
  app.delete('/api/v1/notify', async (c) => { const a = await owner(c); await notify.disconnect(a.name); return c.json({ ok: true }); });

  // Halaman Note untuk agent: hanya baca, dan hanya yang ditautkan di halaman induk pilihan pemilik.
  app.get('/api/v1/note/pages', async (c) => { await need(c, 'note:read'); return c.json({ pages: await pages.list() }); });
  app.get('/api/v1/note/pages/:page', async (c) => { const a = await need(c, 'note:read'); return c.json(await pages.read(c.req.param('page'), a.name)); });
  app.get('/api/v1/note/access', async (c) => { await owner(c); return c.json(await pages.status()); });
  app.put('/api/v1/note/access', async (c) => { const a = await owner(c); await pages.open((await body(c, z.object({ link: z.string().min(1).max(500) }))).link, a.name); return c.json(await pages.status()); });
  app.delete('/api/v1/note/access', async (c) => { const a = await owner(c); await pages.close(a.name); return c.json({ ok: true }); });

  // Brain Files: dua folder di server, hanya baca, hanya pemilik.
  app.get('/api/v1/memory/files', async (c) => { await owner(c); return c.json(await brain.map()); });
  app.get('/api/v1/memory/files/content', async (c) => {
    const a = await owner(c);
    const q = query(c, z.object({ root: z.enum(BRAIN_ROOTS), path: z.string().min(1).max(1000) }));
    return c.json(await brain.read(q.root, q.path, a.name));
  });

  // Isi bank selengkapnya: hanya pemilik.
  app.get('/api/v1/memory/banks', async (c) => { await owner(c); return c.json({ banks: await memory.banks() }); });
  app.get('/api/v1/memory/banks/:bank/tags', async (c) => { await owner(c); return c.json({ tags: await memory.tags(c.req.param('bank')) }); });
  // Pencarian kata, graf, dan drift dihitung dari potret bank. Hindsight hanya dibaca.
  const bank = (c: Context<Env>) => c.req.param('bank')!;
  app.get('/api/v1/memory/banks/:bank/find', async (c) => {
    await owner(c);
    const q = query(c, z.object({ q: z.string().trim().min(2).max(200), tag: z.string().max(100).optional() }));
    return c.json({ results: findFacts(await memory.facts(bank(c)), q.q, q.tag ? [q.tag] : []) });
  });
  app.get('/api/v1/memory/banks/:bank/memories/:id/source', async (c) => { await owner(c); return c.json(await memory.source(bank(c), c.req.param('id'))); });
  app.get('/api/v1/memory/banks/:bank/graph', async (c) => {
    await owner(c);
    const [facts, lib, used] = await Promise.all([memory.facts(bank(c)), library.list(), db.query<{ project: string }>('select distinct project from tasks where project is not null')]);
    return c.json(buildGraph(facts, { skills: lib.skills.map((s) => s.name), projects: used.rows.map((r) => r.project) }));
  });
  app.get('/api/v1/memory/banks/:bank/drift', async (c) => { await owner(c); return c.json(await drift.list(bank(c), await memory.facts(bank(c)))); });
  app.post('/api/v1/memory/banks/:bank/drift/judge', async (c) => { const a = await owner(c); return c.json(await drift.judge(bank(c), await memory.facts(bank(c)), a.name)); });
  app.post('/api/v1/memory/banks/:bank/drift/verdict', async (c) => {
    const a = await owner(c);
    const v = await body(c, z.object({ key: z.string().max(200), verdict: z.enum(['conflict', 'ok']) }));
    return c.json(await drift.decide(bank(c), await memory.facts(bank(c)), v.key, v.verdict, a.name));
  });
  app.post('/api/v1/memory/banks/:bank/search', async (c) => {
    const a = await owner(c);
    const input = await body(c, z.object({
      query: z.string().trim().min(1).max(500),
      tags: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
      match: z.enum(['any', 'all']).default('any'),
    }));
    return c.json(await memory.search(c.req.param('bank'), input, a.name));
  });

  app.get('/api/v1/activity', async (c) => {
    await need(c, 'activity:read');
    const q = query(c, z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), before: z.coerce.number().int().positive().optional(), target: z.string().max(100).optional() }));
    return c.json({ activity: await log.list(q) });
  });

  const secretName = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/, 'diawali huruf, tanpa spasi');
  const item = z.object({ name: secretName, kind: z.enum(KINDS), value: z.string().min(1).max(64_000) });
  const reason = z.string().trim().min(3).max(500);
  async function asker(c: Context<Env>) {
    const actor = await need(c, 'secrets:request');
    if (actor.kind !== 'client') throw new AppError('forbidden', 'Endpoint ini hanya untuk client.');
    return actor;
  }

  app.get('/api/v1/secrets', async (c) => { await need(c, 'secrets:request'); return c.json({ secrets: await vault.list() }); });
  app.post('/api/v1/secrets', async (c) => {
    const a = await owner(c);
    const input = await body(c, item.extend({ project, note: z.string().max(500).default('') }));
    return c.json(await vault.create(input.project, input, input.note, a.name), 201);
  });
  app.put('/api/v1/secrets/:id', async (c) => { const a = await owner(c); return c.json(await vault.update(uuid(c), (await body(c, item.pick({ value: true }))).value, a.name)); });
  app.delete('/api/v1/secrets/:id', async (c) => { const a = await owner(c); await vault.remove(uuid(c), a.name); return c.json({ ok: true }); });
  app.post('/api/v1/secrets/:id/reveal', async (c) => { const a = await owner(c); return c.json({ value: await vault.reveal(uuid(c), a.name) }); });

  app.get('/api/v1/secret-requests', async (c) => { const a = await need(c, 'secrets:request'); return c.json({ requests: await vault.requests(a) }); });
  app.post('/api/v1/secret-requests', async (c) => {
    const a = await asker(c);
    const input = await body(c, z.discriminatedUnion('action', [
      z.object({ action: z.literal('read'), project, names: z.array(secretName).min(1).max(100).optional(), reason }),
      z.object({ action: z.literal('push'), project, items: z.array(item).min(1).max(100), reason }),
    ]));
    return c.json(await vault.ask(a, input), 201);
  });
  app.get('/api/v1/secret-requests/:id', async (c) => { const a = await need(c, 'secrets:request'); return c.json(await vault.request(uuid(c), a)); });
  app.post('/api/v1/secret-requests/:id/decide', async (c) => {
    const a = await owner(c);
    const { decision } = await body(c, z.object({ decision: z.enum(['once', 'hour', 'save', 'deny']) }));
    return c.json(await vault.decide(uuid(c), decision, a));
  });
  app.post('/api/v1/secret-requests/:id/redeem', async (c) => { const a = await asker(c); return c.json(await vault.redeem(uuid(c), a)); });

  app.get('/api/v1/machines', async (c) => { await need(c, 'machines:read'); return c.json({ machines: await machines.list() }); });
  app.post('/api/v1/machines', async (c) => {
    const a = await owner(c);
    const input = await body(c, z.object({
      name: z.string().trim().min(1).max(60), host: z.string().trim().regex(/^[A-Za-z0-9.:_-]{1,253}$/, 'isi alamat IP atau hostname'),
      port: z.number().int().min(1).max(65535).default(22), username: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/), secret_id: z.uuid(),
    }));
    return c.json(await machines.create(input, a.name), 201);
  });
  app.delete('/api/v1/machines/:id', async (c) => { const a = await owner(c); await machines.remove(uuid(c), a.name); return c.json({ ok: true }); });
  app.post('/api/v1/machines/:id/check', async (c) => { await owner(c); return c.json(await machines.recheck(uuid(c))); });
  app.post('/api/v1/machines/:id/trust', async (c) => { const a = await owner(c); return c.json(await machines.trust(uuid(c), (await body(c, z.object({ fingerprint: z.string().max(100) }))).fingerprint, a.name)); });

  const path = z.string().min(1).max(4096);
  app.get('/api/v1/machines/:id/files', async (c) => { await owner(c); return c.json(await machines.files(uuid(c), query(c, z.object({ path: path.optional() })).path)); });
  app.post('/api/v1/machines/:id/files/mkdir', async (c) => { const a = await owner(c); await machines.mkdir(uuid(c), (await body(c, z.object({ path }))).path, a.name); return c.json({ ok: true }); });
  app.post('/api/v1/machines/:id/files/rename', async (c) => { const a = await owner(c); const b = await body(c, z.object({ from: path, to: path })); await machines.rename(uuid(c), b.from, b.to, a.name); return c.json({ ok: true }); });
  app.delete('/api/v1/machines/:id/files', async (c) => { const a = await owner(c); await machines.unlink(uuid(c), query(c, z.object({ path })).path, a.name); return c.json({ ok: true }); });
  app.get('/api/v1/machines/:id/files/content', async (c) => {
    const a = await owner(c);
    const q = query(c, z.object({ path }));
    const file = await machines.read(uuid(c), q.path, a.name);
    // Always a download with a neutral type, so a remote file can never run as a page here.
    return c.body(new Uint8Array(file.data), 200, { 'content-type': 'application/octet-stream', 'x-mtime': String(file.mtime), 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(q.path.split('/').at(-1)!)}` });
  });
  app.put('/api/v1/machines/:id/files/content', async (c) => {
    const a = await owner(c);
    const q = query(c, z.object({ path, mtime: z.coerce.number().int().optional() }));
    const data = Buffer.from(await c.req.arrayBuffer());
    if (data.length > MAX_FILE) throw new AppError('bad_request', 'File lebih dari 25 MB.');
    return c.json(await machines.write(uuid(c), q.path, data, q.mtime, a.name));
  });

  app.get('/api/v1/machines/:id/containers', async (c) => { await owner(c); return c.json({ containers: await machines.containers(uuid(c)) }); });

  const size = { cols: z.coerce.number().int().min(10).max(500), rows: z.coerce.number().int().min(3).max(300) };
  app.get('/api/v1/terminals', async (c) => { await owner(c); return c.json({ terminals: await terminals.list() }); });
  app.post('/api/v1/terminals', async (c) => {
    const a = await owner(c);
    return c.json(await terminals.create(await body(c, z.object({ name: z.string().trim().min(1).max(60), machine_id: z.uuid(), container: z.string().regex(CONTAINER, 'nama container tidak valid').optional() })), a.name), 201);
  });
  app.delete('/api/v1/terminals/:id', async (c) => { const a = await owner(c); await terminals.remove(uuid(c), a.name); return c.json({ ok: true }); });
  app.post('/api/v1/terminals/:id/input', async (c) => { await owner(c); terminals.input(uuid(c), (await body(c, z.object({ data: z.string().min(1).max(100_000) }))).data); return c.json({ ok: true }); });
  app.post('/api/v1/terminals/:id/resize', async (c) => { await owner(c); terminals.resize(uuid(c), await body(c, z.object(size))); return c.json({ ok: true }); });
  app.get('/api/v1/terminals/:id/stream', async (c) => {
    const a = await owner(c);
    const id = uuid(c);
    const q = query(c, z.object(size));
    const encoder = new TextEncoder();
    let stop: (() => void) | undefined;
    let ping: NodeJS.Timeout | undefined;
    let gone = false;
    const end = () => { gone = true; clearInterval(ping); stop?.(); stop = undefined; };
    const stream = new ReadableStream<Uint8Array>({
      async start(ctl) {
        const push = (text: string) => { if (!gone) try { ctl.enqueue(encoder.encode(text)); } catch { end(); } };
        ping = setInterval(() => push(': ping\n\n'), 20_000);
        try {
          const off = await terminals.watch(id, q, a.name, (e) => {
            push(`event: ${e.type}\ndata: ${JSON.stringify(e.type === 'end' ? e.message : e.data)}\n\n`);
            if (e.type === 'end') { end(); try { ctl.close(); } catch { /* already closed by the browser */ } }
          });
          if (gone) off(); else stop = off;
        } catch (err) {
          if (!(err instanceof AppError)) console.error(err);
          push(`event: end\ndata: ${JSON.stringify(err instanceof AppError ? err.message : 'Terminal gagal dibuka.')}\n\n`);
          end();
          try { ctl.close(); } catch { /* already closed by the browser */ }
        }
      },
      cancel: end,
    });
    return c.body(stream, 200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' });
  });

  app.get('/api/v1/deployments', async (c) => { await need(c, 'tasks:read'); return c.json({ deployments: await deployments.list() }); });
  app.post('/api/v1/deployments/review', async (c) => { await owner(c); return c.json(reviewCompose((await body(c, z.object({ compose: z.string().min(1).max(200_000) }))).compose)); });
  app.post('/api/v1/deployments', async (c) => {
    const a = await owner(c);
    const common = {
      machine_id: z.uuid(), project: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,49}$/, 'pakai huruf kecil, angka, dan tanda hubung'), public: z.boolean(), auto_deploy: z.boolean(),
      domain: z.string().trim().toLowerCase().regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'contoh: app.relyon.dev').optional(),
      push_repo: z.string().trim().regex(/^([A-Za-z0-9-]{1,39}\/)?[A-Za-z0-9._-]{1,100}$/, 'contoh: relyondev/nama-repo').optional(),
    };
    return c.json(await deployments.create(await body(c, z.discriminatedUnion('source', [
      z.object({ ...common, source: z.literal('github'), repo: z.string().trim().regex(/^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/?$/, 'contoh: https://github.com/user/repo'), branch: z.string().trim().regex(/^(?!-)[A-Za-z0-9._\/-]{1,200}$/).optional() }),
      z.object({ ...common, source: z.literal('compose'), compose: z.string().min(1).max(200_000) }),
    ])), a.name), 201);
  });

  const cron = z.string().trim().max(100);
  app.get('/api/v1/schedules', async (c) => { await need(c, 'tasks:read'); return c.json({ schedules: await schedules.list() }); });
  app.post('/api/v1/schedules', async (c) => {
    const a = await owner(c);
    return c.json(await schedules.create(await body(c, z.object({ name: z.string().trim().min(2).max(60), cron, title: z.string().trim().min(1).max(200), body: z.string().max(20000).optional(), project: project.optional(), agent: z.enum(AGENTS).optional() })), a.name), 201);
  });
  app.patch('/api/v1/schedules/:id', async (c) => { const a = await owner(c); return c.json(await schedules.update(uuid(c), await body(c, z.object({ enabled: z.boolean().optional(), cron: cron.optional() })), a.name)); });
  app.delete('/api/v1/schedules/:id', async (c) => { const a = await owner(c); await schedules.remove(uuid(c), a.name); return c.json({ ok: true }); });
  app.post('/api/v1/schedules/:id/run', async (c) => { const a = await owner(c); return c.json(await schedules.runNow(uuid(c), a.name)); });
  app.get('/api/v1/schedules/:id/runs', async (c) => { await need(c, 'tasks:read'); return c.json({ runs: await schedules.runs(uuid(c)) }); });

  const stepId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'pakai huruf kecil, angka, dan tanda hubung');
  const flow = z.object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().max(500).default(''),
    project: project.nullable().default(null),
    steps: z.array(z.object({
      id: stepId, title: z.string().trim().min(1).max(80), body: z.string().max(20000).default(''),
      agent: z.enum(AGENTS).nullable().default(null), parent: stepId.nullable().default(null),
    })).max(MAX_STEPS),
  });
  app.get('/api/v1/workflows', async (c) => { await need(c, 'tasks:read'); return c.json({ workflows: await workflows.list() }); });
  app.post('/api/v1/workflows', async (c) => { const a = await owner(c); return c.json(await workflows.create(await body(c, flow), a.name), 201); });
  app.get('/api/v1/workflows/:id', async (c) => { await need(c, 'tasks:read'); return c.json(await workflows.get(uuid(c))); });
  app.put('/api/v1/workflows/:id', async (c) => {
    const a = await owner(c);
    const { note, ...def } = await body(c, flow.extend({ note: z.string().trim().max(200).default('') }));
    return c.json(await workflows.update(uuid(c), def, note, a.name));
  });
  app.delete('/api/v1/workflows/:id', async (c) => { const a = await owner(c); await workflows.remove(uuid(c), a.name); return c.json({ ok: true }); });
  app.get('/api/v1/workflows/:id/versions', async (c) => { await need(c, 'tasks:read'); return c.json({ versions: await workflows.versions(uuid(c)) }); });
  app.post('/api/v1/workflows/:id/versions/:version/restore', async (c) => {
    const a = await owner(c);
    const version = z.coerce.number().int().min(1).safeParse(c.req.param('version'));
    if (!version.success) throw new AppError('not_found', 'Versi tidak ditemukan.');
    return c.json(await workflows.restore(uuid(c), version.data, a.name));
  });
  app.get('/api/v1/workflows/:id/runs', async (c) => { await need(c, 'tasks:read'); return c.json({ runs: await workflows.runs(uuid(c)) }); });
  app.post('/api/v1/workflows/:id/runs', async (c) => { const a = await owner(c); return c.json(await workflows.start(uuid(c), a.name), 201); });
  app.get('/api/v1/workflow-runs/:id', async (c) => { await need(c, 'tasks:read'); return c.json(await workflows.run(uuid(c))); });
  app.post('/api/v1/workflow-runs/:id/cancel', async (c) => { const a = await owner(c); return c.json(await workflows.cancel(uuid(c), a.name)); });
  app.post('/api/v1/workflow-runs/:id/steps/:step/retry', async (c) => {
    const a = await owner(c);
    const step = stepId.safeParse(c.req.param('step'));
    if (!step.success) throw new AppError('not_found', 'Langkah tidak ditemukan.');
    return c.json(await workflows.retry(uuid(c), step.data, a.name));
  });

  // Wizard: rencana dari agent baru dijalankan setelah pemilik menekan mulai.
  app.get('/api/v1/wizard', async (c) => { await owner(c); return c.json({ plans: await wizard.list() }); });
  app.post('/api/v1/wizard', async (c) => { const a = await owner(c); return c.json(await wizard.create(await body(c, z.object({ text: z.string().trim().min(3).max(15000), project: project.optional(), agent: z.enum(AGENTS).optional() })), a.name), 201); });
  app.get('/api/v1/wizard/:id', async (c) => { await owner(c); return c.json(await wizard.get(uuid(c))); });
  app.post('/api/v1/wizard/:id/revise', async (c) => { const a = await owner(c); return c.json(await wizard.revise(uuid(c), (await body(c, z.object({ text: z.string().trim().min(3).max(5000) }))).text, a.name)); });
  app.post('/api/v1/wizard/:id/start', async (c) => { const a = await owner(c); return c.json(await wizard.start(uuid(c), a.name)); });

  // Pemakaian token: mesin mengirim rangkuman harian dari log lokalnya. Hanya angka, tanpa isi percakapan.
  const count = z.number().int().min(0).max(1e13);
  app.post('/api/v1/usage', async (c) => {
    await worker(c);
    const input = await body(c, z.object({
      machine: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/, 'nama mesin tidak valid'),
      days: z.array(z.object({
        day: z.iso.date(),
        rows: z.array(z.object({ harness: z.enum(USAGE_HARNESSES), model: z.string().trim().min(1).max(100), input: count, output: count, cache_read: count, cache_write: count, requests: z.number().int().min(0).max(1e8) })).max(200),
      })).max(62),
    }));
    return c.json(await usage.ingest(input.machine, input.days));
  });
  app.get('/api/v1/usage', async (c) => { await need(c, 'tasks:read'); return c.json(await usage.summary(query(c, z.object({ days: z.coerce.number().int().min(1).max(365).default(30) })).days)); });

  app.get('/api/v1/library', async (c) => { await need(c, 'library:read'); return c.json(await library.list()); });
  app.get('/api/v1/library/skills/:id', async (c) => { await need(c, 'library:read'); return c.json(await library.skill(c.req.param('id'))); });

  app.get('/api/v1/clients', async (c) => { await owner(c); return c.json({ clients: await auth.listClients() }); });
  app.post('/api/v1/clients', async (c) => {
    const a = await owner(c);
    const input = await body(c, z.object({ name: z.string().trim().regex(/^[a-z0-9-]{2,40}$/, 'pakai huruf kecil, angka, dan tanda hubung').refine((n) => n !== 'mike', 'nama ini milik pemilik'), scopes: z.array(z.enum(SCOPES)).min(1) }));
    const created = await auth.createClient(input.name, input.scopes);
    await log.write({ actor: a.name, action: 'client.create', target: created.client.id, detail: input.name });
    return c.json(created, 201);
  });
  app.delete('/api/v1/clients/:id', async (c) => {
    const a = await owner(c);
    const id = uuid(c);
    const name = await auth.revokeClient(id);
    await log.write({ actor: a.name, action: 'client.revoke', target: id, detail: name });
    return c.json({ ok: true });
  });

  app.all('/mcp', async (c) => {
    const token = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
    const actor = token ? await auth.fromToken(token) : null;
    if (!actor) {
      c.header('www-authenticate', 'Bearer');
      throw new AppError('unauthorized', 'MCP butuh token client.');
    }
    if (c.req.method !== 'POST') return c.body(null, 405, { allow: 'POST' });
    return handleMcp(c.req.raw, actor, { tasks, modules, runtime, machines, vault, library, notes, pages, log });
  });

  return { app, modules, auth, vault, machines, terminals, schedules, workflows, notify };
}
