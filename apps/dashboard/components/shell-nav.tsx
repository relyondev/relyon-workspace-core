export const icon = (d: string) => <svg aria-hidden viewBox="0 0 24 24" className="size-6 shrink-0 md:size-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
export const CORE = [
  { href: '/terminal', label: 'Terminal', icon: icon('M3 5h18v14H3zM7 10l3 2.5L7 15M12.5 15H17') },
  { href: '/deploy', label: 'Deploy', icon: icon('M12 16V4M7 9l5-5 5 5M4 15v5h16v-5') },
  { href: '/files', label: 'File', icon: icon('M3 6h6l2 2h10v11H3z') },
  { href: '/machines', label: 'Machine', icon: icon('M4 4h16v7H4zM4 13h16v7H4zM8 7.5h.01M8 16.5h.01') },
  { href: '/secrets', label: 'Secrets', icon: icon('M8 11a4 4 0 100 8 4 4 0 000-8zM11 12l8-8M16 7l3 3') },
  { href: '/library', label: 'Library', icon: icon('M5 4h4v16H5zM9 4h4v16H9zM14 5l4-1 3.500 15-4 1z') },
];
export const PHONE = ['/', '/terminal', '/deploy', '/files'];
export const MENU = [
  { href: '/', label: 'Dashboard', icon: icon('M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z') },
  { href: '/ide', label: 'IDE', icon: icon('M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14') },
  { href: '/memory', label: 'Memory', icon: icon('M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3') },
  { href: '/note', label: 'Note', icon: icon('M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5') },
  { href: '/agent-os', label: 'Agent OS', icon: icon('M12 3v5M12 8a2 2 0 100 4 2 2 0 000-4zM10.5 11.5L6 16M13.5 11.5L18 16M6 16a2 2 0 100 4 2 2 0 000-4zM18 16a2 2 0 100 4 2 2 0 000-4z') },
  { href: '/agent-worker', label: 'Agent Worker', icon: icon('M5 8h14v11H5zM12 8V4M9 13h.01M15 13h.01M2 13h3M19 13h3') },
];
export const TABS = [['/', 'Ringkasan'], ['/blueprint', 'Blueprint'], ['/tasks', 'Task'], ['/chats', 'Percakapan'], ['/wizard', 'Wizard'], ['/schedules', 'Jadwal'], ['/workflows', 'Alur'], ['/modules', 'Modul'], ['/connections', 'Koneksi'], ['/usage', 'Pemakaian'], ['/notifications', 'Notifikasi'], ['/activity', 'Aktivitas'], ['/access', 'Akses']] as const;


const TAB_ICON = icon('M4 6h16M4 12h16M4 18h10');
export const DESTINATIONS: { href: string; label: string; icon: React.ReactNode; words?: string }[] = [
  ...MENU, ...CORE,
  { href: '/memory/graph', label: 'Graf pengetahuan', icon: TAB_ICON, words: 'knowledge visualizer hubungan catatan' }, { href: '/memory/files', label: 'Brain Files', icon: TAB_ICON, words: 'folder pengetahuan project library' }, { href: '/memory/saves', label: 'Simpanan agent', icon: TAB_ICON, words: 'memory bersama ingat keputusan fakta' }, { href: '/memory/drift', label: 'Drift', icon: TAB_ICON, words: 'catatan bertentangan konflik memory' },
  { href: '/tasks', label: 'Task', icon: TAB_ICON, words: 'inbox kerja' }, { href: '/wizard', label: 'Wizard', icon: TAB_ICON, words: 'rencana pecah permintaan jadi task' }, { href: '/chats', label: 'Percakapan', icon: TAB_ICON, words: 'chat obrolan kirim semua agent balasan' }, { href: '/schedules', label: 'Jadwal', icon: TAB_ICON, words: 'cron otomatis rutin' }, { href: '/workflows', label: 'Alur', icon: TAB_ICON, words: 'workflow workflows langkah otomatis kanvas pipeline' }, { href: '/modules', label: 'Modul', icon: TAB_ICON, words: 'module' }, { href: '/connections', label: 'Koneksi', icon: TAB_ICON, words: 'connections status token harness login putus hindsight github hostinger' },
  { href: '/blueprint', label: 'Blueprint', icon: TAB_ICON, words: 'peta sistem agent server project hubungan' },
  { href: '/notifications', label: 'Notifikasi', icon: TAB_ICON, words: 'telegram hp kabar bot pesan' },
  { href: '/usage', label: 'Pemakaian', icon: TAB_ICON, words: 'usage token biaya model claude codex' }, { href: '/activity', label: 'Aktivitas', icon: TAB_ICON, words: 'log riwayat' }, { href: '/access', label: 'Akses harness', icon: TAB_ICON, words: 'token mcp keluar logout' },
];
