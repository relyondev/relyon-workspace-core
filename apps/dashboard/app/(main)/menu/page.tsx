'use client';
import Link from 'next/link';
import { CORE, MENU } from '@/components/shell-nav';

export default function Menu() {
  return (
    <>
      <h1 className="mb-5 pt-2">Menu</h1>
      {[CORE, MENU].map((group, i) => <ul key={i} className="panel mb-6 divide-y divide-line">{group.map((m) => <li key={m.href}><Link href={m.href} className="flex min-h-14 items-center gap-4 px-4 font-semibold">{m.icon}{m.label}</Link></li>)}</ul>)}
    </>
  );
}
