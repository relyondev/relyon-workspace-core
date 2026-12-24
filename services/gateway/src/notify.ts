import { randomBytes } from 'node:crypto';
import type { ActivityLog } from './activity.js';
import { maskText } from './brain.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import { checkNote } from './notes.js';
import type { Vault } from './vault.js';

/**
 * Notifikasi HP lewat Telegram (3.10). Satu arah: bot tidak pernah menjalankan perintah atau menerima jawaban task.
 * Yang dikirim hanya jenis kejadian dan judulnya; pertanyaan, hasil, dan alasan permintaan secret tetap di Workspace.
 */
export const BOT_TOKEN = { project: 'integrasi', name: 'TELEGRAM_BOT_TOKEN' } as const;
export const NOTIFY_KINDS = ['waiting', 'secret', 'failed', 'done'] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];
const DEFAULT_KINDS: NotifyKind[] = ['waiting', 'secret', 'failed'];
const ACTIONS: Record<string, { kind: NotifyKind; text: string; path: (target: string) => string }> = {
  'task.blocked': { kind: 'waiting', text: 'Task menunggu jawaban lo', path: (id) => `/tasks/${id}` },
  'task.failed': { kind: 'failed', text: 'Task gagal', path: (id) => `/tasks/${id}` },
  'task.completed': { kind: 'done', text: 'Task selesai', path: (id) => `/tasks/${id}` },
  'secret.ask.read': { kind: 'secret', text: 'Agent minta izin memakai secret', path: () => '/secrets' },
  'secret.ask.push': { kind: 'secret', text: 'Agent minta menyimpan secret', path: () => '/secrets' },
  'schedule.failed': { kind: 'failed', text: 'Jadwal gagal', path: () => '/schedules' },
  'workflow.failed': { kind: 'failed', text: 'Alur gagal', path: (id) => `/workflows/${id}` },
};
const PAIR_MS = 10 * 60_000; const BATCH = 200; const SINGLE_MAX = 3; const LINES = 10;
const RETRY_MS = 30_000; const REFUSED_MS = 5 * 60_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Target = { chat_id: string; label: string; kinds: NotifyKind[]; last_id: string; last_sent_at: Date | null; last_error: string | null };
type Event = { id: string; action: string; target: string | null; title: string | null };
type Message = { text: string; path: string };
/** `retryMs` memberi tahu kapan boleh mencoba lagi. */
class SendError extends Error { constructor(message: string, readonly retryMs: number) { super(message); } }

const title = (e: Event) => {
  const t = [...(e.title ?? '').replace(/\s+/g, ' ').trim()].slice(0, 150).join('');
  return !t ? '' : checkNote(t) || maskText(t) !== t ? '(judul disembunyikan)' : t;
};
export function compose(events: Event[]): Message[] {
  const one = (e: Event) => { const a = ACTIONS[e.action]!; return { text: [a.text, title(e)].filter(Boolean).join('\n'), path: a.path(e.target && UUID.test(e.target) ? e.target : '') }; };
  if (events.length <= SINGLE_MAX) return events.map(one);
  const lines = events.slice(-LINES).map((e) => `• ${one(e).text.replace('\n', ': ')}`);
  return [{ text: [`${events.length} kabar dari Workspace`, ...lines, events.length > LINES && `dan ${events.length - LINES} lagi`].filter(Boolean).join('\n'), path: '/activity' }];
}

export function createNotify(db: Db, vault: Pick<Vault, 'credential'>, log: Pick<ActivityLog, 'write'>, opts: { publicUrl?: string; api?: string; fetch?: typeof fetch; settleMs?: number } = {}) {
  const site = opts.publicUrl?.trim().replace(/\/+$/, '') || undefined;
  const api = opts.api ?? 'https://api.telegram.org';
  const doFetch = opts.fetch ?? fetch;
  let pair: { code: string; until: number } | undefined;
  let busy = false; let waitUntil = 0;

  const secret = async () => (await db.query<{ id: string }>(`select id from secrets where project = $1 and name = $2 and kind = 'token'`, [BOT_TOKEN.project, BOT_TOKEN.name])).rows[0]?.id;
  const target = async () => (await db.query<Target>('select chat_id, label, kinds, last_id, last_sent_at, last_error from notify_target')).rows[0];

  /** Alamat API Telegram memuat token, jadi error aslinya tidak pernah diteruskan atau dicatat. */
  async function call(method: string, body: object): Promise<any> {
    const id = await secret();
    if (!id) throw new SendError(`Token bot belum ada. Simpan di Secrets, project ${BOT_TOKEN.project}, nama ${BOT_TOKEN.name}, jenis Token.`, REFUSED_MS);
    const token = (await vault.credential(id)).value.trim();
    if (!/^\d{5,20}:[\w-]{30,100}$/.test(token)) throw new SendError('Bentuk token bot tidak sesuai. Salin ulang dari BotFather ke Secrets.', REFUSED_MS);
    let res: Response; let data: any;
    try {
      res = await doFetch(`${api}/bot${token}/${method}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      data = await res.json().catch(() => null);
    } catch { throw new SendError('Telegram tidak bisa dihubungi.', RETRY_MS); }
    if (res.ok && data?.ok) return data.result;
    if (res.status === 401 || res.status === 404) throw new SendError('Token bot ditolak Telegram. Mungkin sudah dicabut di BotFather.', REFUSED_MS);
    if (res.status === 403) throw new SendError('Bot diblokir atau chat-nya dihapus. Sambungkan ulang.', REFUSED_MS);
    if (res.status === 409) throw new SendError('Bot ini dipakai aplikasi lain. Buat bot khusus untuk Workspace.', REFUSED_MS);
    if (res.status === 429) throw new SendError('Telegram meminta jeda.', Math.min(Math.max(Number(data?.parameters?.retry_after) || 30, 1), 3600) * 1000);
    throw new SendError(`Telegram menjawab HTTP ${res.status}.`, res.status >= 500 ? RETRY_MS : REFUSED_MS);
  }
  const forOwner = async <T>(fn: () => Promise<T>): Promise<T> => { try { return await fn(); } catch (err) { throw err instanceof SendError ? new AppError('unavailable', err.message) : err; } };

  const send = (chat: string, m: Message) => call('sendMessage', {
    chat_id: Number(chat), text: m.text, link_preview_options: { is_disabled: true },
    ...(site && { reply_markup: { inline_keyboard: [[{ text: 'Buka di Workspace', url: `${site}${m.path}` }]] } }),
  });

  async function status() {
    const t = await target();
    return { token: !!(await secret()), connected: !!t, label: t?.label ?? null, kinds: t?.kinds ?? DEFAULT_KINDS, last_sent_at: t?.last_sent_at ?? null, error: t?.last_error ?? null };
  }

  return {
    status,

    /** Tautan sekali pakai: hanya chat pribadi yang mengirim kode ini yang jadi tujuan. */
    start: () => forOwner(async () => {
      const me = await call('getMe', {});
      if (!/^\w{3,64}$/.test(me?.username ?? '')) throw new AppError('unavailable', 'Jawaban Telegram tidak bisa dibaca.');
      pair = { code: randomBytes(16).toString('hex'), until: Date.now() + PAIR_MS };
      return { url: `https://t.me/${me.username}?start=${pair.code}`, bot: me.username as string, expires_at: new Date(pair.until).toISOString() };
    }),

    confirm: (by: string) => forOwner(async () => {
      if (!pair || Date.now() > pair.until) { pair = undefined; throw new AppError('conflict', 'Tautannya kedaluwarsa. Buat yang baru.'); }
      const code = pair.code;
      const updates = (await call('getUpdates', { offset: -100, limit: 100, timeout: 0, allowed_updates: ['message'] })) as any[];
      const chat = updates.map((u) => u?.message).find((m) => m?.chat?.type === 'private' && Number.isSafeInteger(m.chat.id) && m.text === `/start ${code}`)?.chat;
      if (!chat) return status();
      // Pesan tes dulu: baru disimpan kalau benar-benar sampai.
      const used = pair; pair = undefined;
      try { await send(String(chat.id), { text: 'Workspace tersambung. Kabar penting akan masuk ke sini.', path: '/' }); } catch (err) { pair = used; throw err; }
      waitUntil = 0;
      const label = [chat.first_name, chat.username && `@${chat.username}`].filter((x) => typeof x === 'string' && x).join(' ');
      await db.query(`insert into notify_target (chat_id, label, kinds, last_id, last_sent_at) values ($1, $2, $3, (select coalesce(max(id), 0) from activity), now())
        on conflict (one) do update set chat_id = excluded.chat_id, label = excluded.label, last_id = excluded.last_id, last_sent_at = now(), last_error = null`, [chat.id, label, DEFAULT_KINDS]);
      await log.write({ actor: by, action: 'notify.connect' });
      return status();
    }),

    async kinds(kinds: NotifyKind[], by: string) {
      const res = await db.query('update notify_target set kinds = $1', [[...new Set(kinds)]]);
      if (!res.rowCount) throw new AppError('conflict', 'Telegram belum tersambung.');
      await log.write({ actor: by, action: 'notify.kinds', detail: kinds.join(', ') });
      return status();
    },
    test: () => forOwner(async () => {
      const t = await target();
      if (!t) throw new AppError('conflict', 'Telegram belum tersambung.');
      await send(t.chat_id, { text: 'Tes dari Workspace. Notifikasi berfungsi.', path: '/' });
      waitUntil = 0;
      await db.query('update notify_target set last_sent_at = now(), last_error = null');
      return status();
    }),
    async disconnect(by: string) {
      pair = undefined;
      await db.query('delete from notify_target');
      await log.write({ actor: by, action: 'notify.disconnect' });
    },

    /** Dipanggil tiap beberapa detik. Posisi baru maju setelah terkirim, jadi kabar tidak hilang saat Telegram mati. */
    async tick(): Promise<void> {
      if (busy || Date.now() < waitUntil) return;
      busy = true;
      try {
        const t = await target();
        if (!t) return;
        // Baris yang terlalu baru ditunggu dulu, supaya yang ditulis bersamaan tidak terlewat. Kabar lebih dari sehari dilewati.
        const rows = (await db.query<Event & { old: boolean }>(
          `select a.id, a.action, a.target, coalesce(k.title, case when a.action like 'schedule.%' or a.action like 'workflow.%' then a.actor end) as title, a.at < now() - interval '1 day' as old
           from activity a left join tasks k on a.action like 'task.%' and k.id::text = a.target
           where a.id > $1 and a.at < now() - $2 * interval '1 millisecond' and a.action = any($3) order by a.id limit ${BATCH}`,
          [t.last_id, opts.settleMs ?? 2000, Object.keys(ACTIONS)])).rows;
        if (!rows.length) return;
        const events = rows.filter((e) => !e.old && t.kinds.includes(ACTIONS[e.action]!.kind));
        const messages = compose(events);
        const moved = (id: string, sent: boolean) => db.query(`update notify_target set last_id = greatest(last_id, $1), last_error = null, last_sent_at = case when $2 then now() else last_sent_at end where chat_id = $3`, [id, sent, t.chat_id]);
        try {
          for (const [i, m] of messages.entries()) { await send(t.chat_id, m); if (messages.length > 1) await moved(events[i]!.id, true); }
          await moved(rows.at(-1)!.id, messages.length > 0);
        } catch (err) {
          if (!(err instanceof SendError)) throw err;
          waitUntil = Date.now() + err.retryMs;
          await db.query('update notify_target set last_error = $1', [err.message]);
        }
      } finally { busy = false; }
    },
  };
}
export type Notify = ReturnType<typeof createNotify>;
