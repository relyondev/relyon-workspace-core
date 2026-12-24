'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const PAGES = [['/memory', 'Pencarian'], ['/memory/files', 'Brain Files'], ['/memory/graph', 'Graf'], ['/memory/drift', 'Drift'], ['/memory/saves', 'Simpanan']] as const;
export default function MemoryLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  return <><nav aria-label="Bagian memory" className="mb-6 flex flex-wrap gap-2">{PAGES.map(([href, label]) => <Link key={href} href={href} aria-current={path === href ? 'page' : undefined} className={`btn ${path === href ? 'btn-main' : ''}`}>{label}</Link>)}</nav>{children}</>;
}
