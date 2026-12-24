'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Confirm } from '@/components/confirm';
import { ErrorText, Load, Status } from '@/components/ui';
import { api, useAction, useApi, type NotifyStatus } from '@/lib/api';
import { ago } from '@/lib/format';

type Kind = NotifyStatus['kinds'][number];
type Pair = { url: string; bot: string; expires_at: string };
const KINDS: [Kind, string, string][] = [
  ['waiting', 'Agent butuh keputusan', 'Task berhenti dan menunggu jawaban lo'],
  ['secret', 'Permintaan secret', 'Agent minta izin memakai atau menyimpan secret'],
  ['failed', 'Ada yang gagal', 'Task, jadwal, atau alur gagal'],
  ['done', 'Task selesai', 'Tiap task yang selesai, bisa ramai'],
];

function Connect({ token, done }: { token: boolean; done: () => void }) {
  const [pair, setPair] = useState<Pair>();
  const make = useAction(); const check = useAction();
  const look = () => check.run(async () => { const s = await api<NotifyStatus>('/notify/pair/check', 'POST'); if (s.connected) done(); });
  useEffect(() => {
    if (!pair || check.error) return;
    const t = setInterval(() => { if (!document.hidden) void look(); }, 3000);
    return () => clearInterval(t);
  }, [pair, check.error]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="panel p-5">
      <p className="font-semibold">Sambungkan Telegram</p>
      <ol className="mt-3 flex max-w-prose list-decimal flex-col gap-3 pl-5">
        <li>Di Telegram, buka <a className="text-accent underline underline-offset-4" href="https://t.me/BotFather" target="_blank" rel="noreferrer">BotFather</a>, kirim <b>/newbot</b>, dan ikuti petunjuknya. Pakai bot khusus untuk Workspace.</li>
        <li>{token ? 'Token bot sudah tersimpan di Secrets.' : <>Simpan token dari BotFather di <Link className="text-accent underline underline-offset-4" href="/secrets">Secrets</Link>: project <b>integrasi</b>, nama <b>TELEGRAM_BOT_TOKEN</b>, jenis Token.</>}</li>
        <li>Buka bot lewat tautan sekali pakai, lalu tekan <b>Start</b> di Telegram.
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {pair ? <a className="btn btn-main inline-flex items-center" href={pair.url} target="_blank" rel="noreferrer">Buka @{pair.bot}</a> : <button className="btn btn-main" disabled={!token || make.busy} onClick={() => make.run(async () => setPair(await api<Pair>('/notify/pair', 'POST')))}>{make.busy ? 'Mengecek…' : 'Buat tautan'}</button>}
            {pair && !check.error && <p role="status" className="text-sm text-soft">Menunggu lo menekan Start…</p>}
            {pair && check.error && <button className="btn" onClick={() => { check.run(async () => {}); setPair(undefined); }}>Ulangi</button>}
          </div>
          <ErrorText>{make.error ?? check.error}</ErrorText>
        </li>
      </ol>
    </div>
  );
}

export default function Notifications() {
  const { data, error, refresh } = useApi<NotifyStatus>('/notify', 30_000);
  const { busy, error: failed, run } = useAction();
  const [sent, setSent] = useState(false);
  const toggle = (k: Kind) => run(async () => { await api('/notify', 'PATCH', { kinds: data!.kinds.includes(k) ? data!.kinds.filter((x) => x !== k) : [...data!.kinds, k] }); await refresh(); });
  return (
    <>
      <h1>Notifikasi</h1>
      <p className="mb-5 mt-1 max-w-[65ch] text-soft">Kabar penting masuk ke Telegram di HP lo. Yang dikirim cuma jenis kejadian dan judulnya. Isi pertanyaan dan hasil tetap di Workspace, dan bot tidak menerima perintah.</p>
      <Load data={data} error={error} retry={refresh}>
        {data && (!data.connected ? <Connect token={data.token} done={() => void refresh()} /> : (
          <>
            <div className="panel mb-6 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="wrap-any">{data.label || 'Telegram'}</h2><Status tone={data.error ? 'bad' : 'good'}>{data.error ? 'Gagal kirim' : 'Tersambung'}</Status></div>
              {data.error && <p className="mt-2">{data.error} Kabar yang tertunda dikirim lagi otomatis.</p>}
              {data.last_sent_at && <p className="mt-2 text-sm text-soft">Terakhir terkirim {ago(data.last_sent_at)}</p>}
              <div className="mt-4 flex flex-wrap items-center gap-2"><button className="btn" disabled={busy} onClick={() => { setSent(false); void run(async () => { await api('/notify/test', 'POST'); setSent(true); await refresh(); }); }}>Kirim tes</button><Confirm label="Putuskan" sure="Ya, putuskan Telegram" action={async () => { await api('/notify', 'DELETE'); await refresh(); }} />{sent && <p role="status" className="text-sm text-soft">Terkirim. Cek HP lo.</p>}</div>
              <ErrorText>{failed}</ErrorText>
            </div>
            <h2 className="mb-3">Yang dikirim</h2>
            <ul className="panel divide-y divide-line">{KINDS.map(([k, label, hint]) => <li key={k}><label className="flex min-h-14 cursor-pointer items-center gap-4 px-4 py-3"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={data.kinds.includes(k)} disabled={busy} onChange={() => toggle(k)} /><span><span className="block font-semibold">{label}</span><span className="block text-sm text-soft">{hint}</span></span></label></li>)}</ul>
          </>
        ))}
      </Load>
    </>
  );
}
