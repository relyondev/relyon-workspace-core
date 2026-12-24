'use client';
import { useState } from 'react';
import { ErrorText } from './ui';
import { useAction } from '@/lib/api';

/** A destructive button that asks once, in place. */
export function Confirm({ label, sure, action }: { label: string; sure: string; action: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  if (!open) return <button className="btn" onClick={() => setOpen(true)}>{label}</button>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn text-bad!" disabled={busy} onClick={async () => { if (await run(action)) setOpen(false); }}>{sure}</button>
      <button className="btn" onClick={() => setOpen(false)}>Batal</button><ErrorText>{error}</ErrorText>
    </span>
  );
}
