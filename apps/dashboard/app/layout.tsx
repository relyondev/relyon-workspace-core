import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = { title: 'Workspace', robots: { index: false, follow: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

// Before first paint, so a saved light mode never flashes dark.
const MODE = "try{if(localStorage.getItem('mode')==='light')document.documentElement.dataset.mode='light'}catch{}";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="id" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: MODE }} /></head><body>{children}</body></html>;
}
