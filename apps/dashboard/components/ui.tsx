import type { ApiError } from '@/lib/api';
import type { Tone } from '@/lib/format';

export function Status({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className="tag" data-tone={tone}><i aria-hidden />{children}</span>;
}
export function ErrorText({ children }: { children?: React.ReactNode }) {
  return <p role="alert" className="text-sm font-medium text-bad empty:hidden">{children}</p>;
}
export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="panel p-5"><p className="font-semibold">{title}</p>{children && <p className="mt-1 text-soft">{children}</p>}</div>;
}
/** Loading and error states for one request. Old data stays visible with a warning. */
export function Load({ data, error, retry, children }: { data: unknown; error?: ApiError; retry: () => void; children: React.ReactNode }) {
  if (data) return <>{error && <p role="status" className="mb-4 rounded-lg border border-warn px-4 py-3 text-sm">Data belum diperbarui. {error.message}</p>}{children}</>;
  if (error) return <div className="panel p-5"><p className="font-semibold">Gagal memuat</p><p className="mt-1 text-soft">{error.message}</p><button className="btn mt-4" onClick={retry}>Coba lagi</button></div>;
  return <p role="status" className="p-5 text-soft">Memuat…</p>;
}

/** Every "add" button: a plus, which turns into a cross while its form is open. The label is for screen readers and hover. */
export function AddButton({ label, open = false, onClick }: { label: string; open?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="btn btn-main btn-icon" aria-label={open ? 'Tutup' : label} title={open ? 'Tutup' : label} aria-expanded={open} onClick={onClick}>
      <svg aria-hidden viewBox="0 0 24 24" className={`size-5 transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-45' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
    </button>
  );
}
