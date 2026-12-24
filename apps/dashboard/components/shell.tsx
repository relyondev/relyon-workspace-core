'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Palette } from './palette';
import { CORE, DESTINATIONS, MENU, PHONE, TABS, icon } from './shell-nav';

function ModeButton() {
  const flip = () => {
    const light = document.documentElement.dataset.mode !== 'light';
    document.documentElement.dataset.mode = light ? 'light' : 'dark';
    try { localStorage.setItem('mode', light ? 'light' : 'dark'); } catch { /* private mode: lasts until reload */ }
  };
  return <button className="btn btn-icon" aria-label="Ganti mode terang atau gelap" onClick={flip}>{icon('M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.400 1.400M18.400 5.600L17 7M7 17l-1.400 1.400M12 8a4 4 0 100 8 4 4 0 000-8z')}</button>;
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const inDashboard = TABS.some(([href]) => (href === '/' ? path === '/' : path.startsWith(href)));
  const active = (href: string) => (href === '/' ? inDashboard : path.startsWith(href));
  const here = path === '/menu' ? 'Menu' : DESTINATIONS.find((d) => (d.href === '/' ? path === '/' : path.startsWith(d.href)))?.label;
  const phone = [...DESTINATIONS.filter((d) => PHONE.includes(d.href)).sort((a, b) => PHONE.indexOf(a.href) - PHONE.indexOf(b.href)), { href: '/menu', label: 'Menu', icon: icon('M4 6h16M4 12h16M4 18h16') }];
  const inPhone = PHONE.some(active);
  return (
    <div className="md:grid md:min-h-dvh md:grid-cols-[216px_minmax(0,1fr)]">
      <nav aria-label="Menu utama" className="sticky top-0 hidden h-dvh flex-col overflow-y-auto px-2.5 pb-4 md:flex">
        <p className="px-3.5 pb-5 pt-5 text-xl font-light tracking-tight">Workspace</p>
        {[{ title: null, items: MENU }, { title: 'Core', items: CORE }].map((g) => (
          <div key={g.title} className="flex flex-col gap-0.5">
            {g.title && <p className="px-3.5 pb-1.5 pt-5 text-xs text-soft">{g.title}</p>}
            {g.items.map((m) => <Link key={m.href} href={m.href} aria-current={active(m.href) ? 'page' : undefined} className={`flex min-h-10 items-center gap-3 rounded-full px-3.5 ${active(m.href) ? 'glow' : 'text-soft hover:bg-page hover:text-ink'}`}>{m.icon}{m.label}</Link>)}
          </div>
        ))}
      </nav>
      <nav aria-label="Menu utama" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 gap-1 border-t border-line bg-panel/85 px-1.5 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden">
        {phone.map((m) => {
          const on = m.href === '/menu' ? !inPhone : active(m.href);
          return <Link key={m.href} href={m.href} aria-current={on ? 'page' : undefined} className={`my-1 flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-lg text-xs ${on ? 'glow' : 'text-soft'}`}>{m.icon}{m.label}</Link>;
        })}
      </nav>
      <div className="min-w-0">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 px-4 backdrop-blur-xl md:px-8">
          <p className="mr-auto min-w-0 truncate text-sm text-soft">workspace{here && <> / <span className="text-ink">{here.toLowerCase()}</span></>}</p>
          <Palette /><ModeButton />
        </header>
        <div className="mx-auto w-full max-w-[1280px] px-4 pb-28 pt-2 md:px-8 md:pb-10 md:pt-4">
          {inDashboard && (
            <nav aria-label="Bagian dashboard" className="seg mb-6">
              {TABS.map(([href, label]) => {
                const on = href === '/' ? path === '/' : path.startsWith(href);
                return <Link key={href} href={href} aria-current={on ? 'page' : undefined} className={on ? 'glow' : ''}>{label}</Link>;
              })}
            </nav>
          )}
          <main>{children}</main>
        </div>
      </div>
    </div>
  );
}
