import type { Connection, Machine, Module, Review, ReviewFile, Schedule, SecretKind, SecretRequest, Session, TaskStatus, WorkflowRun, WorkflowRunStep } from './api';

export function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'baru saja';
  if (s < 3600) return `${Math.floor(s / 60)} menit lalu`;
  if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`;
  return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}
export const clock = (iso: string) => new Date(iso).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export type Tone = 'ask' | 'live' | 'good' | 'bad' | 'warn' | 'mute';
export const TASK: Record<TaskStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Antre', tone: 'mute' }, running: { label: 'Jalan', tone: 'live' }, blocked: { label: 'Nunggu lo', tone: 'ask' },
  completed: { label: 'Selesai', tone: 'good' }, failed: { label: 'Gagal', tone: 'bad' }, cancelled: { label: 'Batal', tone: 'mute' },
};
export const MODULE: Record<Module['status'], { label: string; tone: Tone }> = {
  online: { label: 'Aktif', tone: 'good' }, degraded: { label: 'Terganggu', tone: 'warn' }, offline: { label: 'Offline', tone: 'bad' },
  disabled: { label: 'Dimatikan', tone: 'mute' }, not_installed: { label: 'Belum terhubung', tone: 'mute' },
};
export const CONNECTION: Record<Connection['status'], { label: string; tone: Tone }> = {
  connected: { label: 'Terhubung', tone: 'good' }, unverified: { label: 'Belum diuji', tone: 'mute' }, degraded: { label: 'Terganggu', tone: 'warn' },
  disconnected: { label: 'Putus', tone: 'bad' }, not_configured: { label: 'Belum diatur', tone: 'ask' }, disabled: { label: 'Dimatikan', tone: 'mute' },
};
export const SESSION: Record<Session['state'], { label: string; tone: Tone }> = {
  working: { label: 'Kerja', tone: 'live' }, blocked: { label: 'Nunggu lo', tone: 'ask' }, idle: { label: 'Siap', tone: 'good' }, offline: { label: 'Terputus', tone: 'bad' },
};
export const MACHINE: Record<Machine['status'], { label: string; tone: Tone }> = {
  online: { label: 'Terhubung', tone: 'good' }, offline: { label: 'Offline', tone: 'bad' }, untrusted: { label: 'Perlu konfirmasi', tone: 'warn' }, unchecked: { label: 'Mengecek', tone: 'mute' },
};
export const RUN: Record<NonNullable<Schedule['last']>['status'], { label: string; tone: Tone }> = { running: { label: 'Jalan', tone: 'live' }, ok: { label: 'Beres', tone: 'good' }, failed: { label: 'Gagal', tone: 'bad' } };
export const STEP: Record<WorkflowRunStep['status'], { label: string; tone: Tone }> = {
  pending: { label: 'Menunggu', tone: 'mute' }, running: { label: 'Jalan', tone: 'live' }, completed: { label: 'Selesai', tone: 'good' },
  failed: { label: 'Gagal', tone: 'bad' }, skipped: { label: 'Dilewati', tone: 'mute' }, cancelled: { label: 'Batal', tone: 'mute' },
};
export const FLOW: Record<WorkflowRun['status'], { label: string; tone: Tone }> = {
  running: { label: 'Jalan', tone: 'live' }, completed: { label: 'Selesai', tone: 'good' }, failed: { label: 'Gagal', tone: 'bad' }, cancelled: { label: 'Batal', tone: 'mute' },
};
export const REVIEW: Record<Review['state'], { label: string; tone: Tone }> = {
  waiting: { label: 'Menunggu agent', tone: 'mute' }, pending: { label: 'Siap direview', tone: 'ask' }, approved: { label: 'Disetujui', tone: 'good' },
  rejected: { label: 'Ditolak', tone: 'bad' }, unavailable: { label: 'Tidak bisa dibaca', tone: 'warn' },
};
export const CHANGE: Record<ReviewFile['status'], { label: string; tone: Tone }> = {
  A: { label: 'Baru', tone: 'good' }, M: { label: 'Diubah', tone: 'live' }, D: { label: 'Dihapus', tone: 'bad' }, T: { label: 'Jenis berubah', tone: 'warn' },
};
export const KIND: Record<SecretKind, string> = { api_key: 'API key', env: 'Env', token: 'Token', password: 'Password', ssh_key: 'SSH key' };
export const REQUEST: Record<SecretRequest['status'], string> = { pending: 'Nunggu lo', approved: 'Diizinkan', denied: 'Ditolak', used: 'Sudah dipakai', saved: 'Tersimpan', expired: 'Kedaluwarsa' };
export const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`);

export const ACTION: Record<string, string> = {
  'task.create': 'membuat task', 'task.start': 'mulai mengerjakan', 'task.blocked': 'bertanya', 'task.respond': 'menjawab', 'task.completed': 'menyelesaikan',
  'task.failed': 'gagal mengerjakan', 'task.cancel': 'membatalkan', 'task.retry': 'mengulang', 'module.enable': 'menyalakan modul', 'module.disable': 'mematikan modul',
  'client.create': 'menambah akses', 'client.revoke': 'mencabut akses', 'auth.login': 'login',
  'secret.create': 'menyimpan secret', 'secret.update': 'mengubah secret', 'secret.delete': 'menghapus secret', 'secret.view': 'melihat secret', 'secret.read': 'mengambil secret',
  'secret.ask.read': 'minta izin memakai secret', 'secret.ask.push': 'minta izin menyimpan secret', 'secret.once': 'mengizinkan sekali', 'secret.hour': 'mengizinkan satu jam', 'secret.save': 'menyetujui penyimpanan', 'secret.deny': 'menolak permintaan',
  'machine.create': 'menambah machine', 'machine.trust': 'mempercayai host', 'machine.delete': 'menghapus machine',
  'terminal.create': 'menyimpan terminal', 'terminal.open': 'membuka terminal', 'terminal.delete': 'menghapus terminal', 'deploy.create': 'meminta deploy',
  'task.followup': 'melanjutkan percakapan', 'schedule.create': 'membuat jadwal', 'schedule.update': 'mengubah jadwal', 'schedule.pause': 'menjeda jadwal', 'schedule.delete': 'menghapus jadwal', 'schedule.run': 'menjalankan jadwal', 'schedule.failed': 'menemukan masalah',
  'memory.search': 'mencari di memory', 'memory.drift': 'meminta penilaian catatan', 'notify.connect': 'menyambungkan Telegram', 'notify.disconnect': 'memutus Telegram', 'notify.kinds': 'mengubah jenis notifikasi', 'note.read': 'membaca halaman Note', 'note.brief': 'memberi halaman Note ke agent', 'note.open': 'membuka halaman Note untuk agent', 'note.close': 'menutup halaman Note untuk agent', 'brain.read': 'membuka file pengetahuan', 'memory.save': 'menyimpan ke memory', 'memory.delete': 'menghapus dari memory', 'memory.brief': 'memberi catatan ke agent',
  'wizard.start': 'menjalankan rencana',
  'review.approve': 'menyetujui perubahan', 'review.reject': 'menolak perubahan', 'review.revision': 'meminta revisi perubahan',
  'workflow.create': 'membuat alur', 'workflow.update': 'mengubah alur', 'workflow.restore': 'memulihkan versi alur', 'workflow.delete': 'menghapus alur',
  'workflow.run': 'menjalankan alur', 'workflow.cancel': 'membatalkan run alur', 'workflow.retry': 'mengulang langkah alur', 'workflow.failed': 'menemukan alur yang gagal',
  'file.read': 'membuka file', 'file.write': 'menyimpan file', 'file.mkdir': 'membuat folder', 'file.rename': 'mengganti nama', 'file.delete': 'menghapus file',
};
