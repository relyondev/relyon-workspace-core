import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { NOT_LOGGED_IN, judgeConnections, type Inputs } from '../src/connections.js';

const spec = parse(readFileSync(fileURLToPath(new URL('../../../contracts/openapi.yaml', import.meta.url)), 'utf8'));
const ajv = new Ajv2020({ strict: false });
(addFormats as unknown as (a: unknown) => void)(ajv);
ajv.addSchema({ $id: 'spec', ...spec });
const validate = ajv.compile({ $ref: 'spec#/components/schemas/Connection' });

const now = new Date('2026-12-22T12:00:00Z');
const none: Inputs = { secrets: [], modules: [], sessions: [], machines: [] };
const judge = (over: Partial<Inputs> = {}) => {
  const out = judgeConnections({ ...none, ...over });
  // Bentuk yang sampai ke klien: tanggal jadi string ISO. Setiap hasil harus lolos kontrak.
  for (const c of JSON.parse(JSON.stringify(out))) expect(validate(c), JSON.stringify([c, validate.errors])).toBe(true);
  return out;
};
const byId = (list: ReturnType<typeof judge>, id: string) => list.find((c) => c.id === id)!;
const session = (harness: string, state: 'working' | 'blocked' | 'idle' | 'offline', last_output = '') => ({ harness, state, last_output, seen_at: now });

describe('judgeConnections', () => {
  it('pengecekan kontrak menolak bentuk yang salah, jadi lolosnya test lain berarti sesuatu', () => {
    const ok = { id: 'x', group: 'token', name: 'x', status: 'connected', message: null, checked_at: null, hint: null };
    expect(validate(ok)).toBe(true);
    expect(validate({ ...ok, status: 'terhubung' })).toBe(false);
    expect(validate({ ...ok, value: 'rahasia' })).toBe(false);
    expect(validate({ ...ok, checked_at: 'kemarin' })).toBe(false);
  });

  it('tanpa data: token dan harness belum terhubung, tidak ada yang dilaporkan terhubung', () => {
    const list = judge();
    expect(list.map((c) => c.id)).toEqual(['token:HOSTINGER_API_TOKEN', 'token:GITHUB_TOKEN', 'harness:claude', 'harness:codex', 'harness:antigravity']);
    expect(list.every((c) => c.status === 'not_configured')).toBe(true);
    expect(byId(list, 'token:GITHUB_TOKEN').hint).toContain('integrasi');
  });

  describe('token', () => {
    it('tersimpan tapi belum diuji bukan "terhubung"', () => {
      const list = judge({ secrets: [{ project: 'integrasi', name: 'GITHUB_TOKEN', kind: 'token' }] });
      expect(byId(list, 'token:GITHUB_TOKEN')).toMatchObject({ status: 'unverified', hint: null });
      expect(byId(list, 'token:HOSTINGER_API_TOKEN').status).toBe('not_configured');
    });
    it('jenis selain Token dianggap salah simpan', () => {
      const list = judge({ secrets: [{ project: 'integrasi', name: 'GITHUB_TOKEN', kind: 'password' }] });
      expect(byId(list, 'token:GITHUB_TOKEN')).toMatchObject({ status: 'degraded', hint: expect.stringContaining('Token') });
    });
    it('nama yang sama di project lain tidak dihitung', () => {
      const list = judge({ secrets: [{ project: 'lain', name: 'GITHUB_TOKEN', kind: 'token' }] });
      expect(byId(list, 'token:GITHUB_TOKEN').status).toBe('not_configured');
    });
    it('kolom lain di baris secret tidak ikut keluar', () => {
      const row = { project: 'integrasi', name: 'GITHUB_TOKEN', kind: 'token', sealed: 'RAHASIA-DUMMY', value: 'RAHASIA-DUMMY' };
      expect(JSON.stringify(judge({ secrets: [row] }))).not.toContain('RAHASIA-DUMMY');
    });
  });

  describe('harness', () => {
    it('belum login terbaca dari kalimat bridge dan memberi perintah login yang benar', () => {
      const list = judge({ sessions: [session('claude', 'idle', `${NOT_LOGGED_IN}. Buka Terminal, lalu login sekali.`), session('codex', 'idle', `${NOT_LOGGED_IN}. Buka Terminal.`)] });
      expect(byId(list, 'harness:claude')).toMatchObject({ status: 'not_configured', message: 'Belum login.', hint: expect.stringContaining('claude auth login') });
      expect(byId(list, 'harness:codex').hint).toContain('codex login --device-auth');
      expect(byId(list, 'harness:antigravity').message).toBe('Bridge belum pernah melapor.');
    });
    it('sudah login dan idle, kerja, atau menunggu jawaban dianggap terhubung', () => {
      const list = judge({ sessions: [session('claude', 'idle'), session('codex', 'working', 'mengedit file'), session('antigravity', 'blocked', 'Boleh hapus folder?')] });
      expect(list.filter((c) => c.group === 'harness').map((c) => c.status)).toEqual(['connected', 'connected', 'connected']);
      expect(byId(list, 'harness:codex').message).toBe('Sedang mengerjakan task.');
      expect(byId(list, 'harness:antigravity').message).toBe('Menunggu jawaban lo.');
    });
    it('output agent yang kebetulan diawali "Belum login" tidak mengubah harness yang sedang kerja', () => {
      const list = judge({ sessions: [session('claude', 'working', `${NOT_LOGGED_IN} ke staging, lanjut`)] });
      expect(byId(list, 'harness:claude').status).toBe('connected');
    });
    it('bridge yang berhenti melapor terlihat putus walau terakhir idle', () => {
      const list = judge({ sessions: [session('claude', 'offline', `${NOT_LOGGED_IN}.`)] });
      expect(byId(list, 'harness:claude')).toMatchObject({ status: 'disconnected', message: 'Bridge berhenti melapor.' });
    });
    it('memakai sesi terbaru kalau satu harness punya beberapa sesi', () => {
      const old = { ...session('claude', 'offline'), seen_at: new Date('2026-12-20T00:00:00Z') };
      expect(byId(judge({ sessions: [old, session('claude', 'idle')] }), 'harness:claude').status).toBe('connected');
    });
  });

  describe('Hindsight (modul memory)', () => {
    const mod = (status: 'online' | 'degraded' | 'offline' | 'disabled' | 'not_installed', checked_at: Date | null = now, message: string | null = null) =>
      ({ id: 'memory-hindsight', menu: 'memory', provider: 'Hindsight', status, message, checked_at });
    const get = (m: ReturnType<typeof mod>) => byId(judge({ modules: [m, { ...mod('online'), id: 'ide', menu: 'ide', provider: 'IDE' }] }), 'module:memory-hindsight');

    it('hanya modul memory yang masuk daftar', () => {
      expect(judge({ modules: [{ ...mod('online'), id: 'ide', menu: 'ide', provider: 'IDE' }] }).some((c) => c.group === 'module')).toBe(false);
    });
    it('memetakan status modul', () => {
      expect(get(mod('online')).status).toBe('connected');
      expect(get(mod('degraded', now, 'Health check menjawab HTTP 503'))).toMatchObject({ status: 'degraded', message: 'Health check menjawab HTTP 503' });
      expect(get(mod('offline', now, 'Tidak bisa dihubungi')).status).toBe('disconnected');
      expect(get(mod('disabled', null)).status).toBe('disabled');
      expect(get(mod('not_installed', null))).toMatchObject({ status: 'not_configured', hint: expect.stringContaining('MEMORY_HEALTH_URL') });
    });
    it('belum pernah dicek bukan "putus"', () => {
      expect(get(mod('offline', null, 'Belum dicek'))).toMatchObject({ status: 'unverified', message: 'Belum dicek.' });
    });
  });

  describe('machine', () => {
    const m = (status: 'unchecked' | 'online' | 'offline' | 'untrusted', message: string | null = null) => ({ id: 'a1', name: 'Hostinger', status, message, checked_at: status === 'unchecked' ? null : now });
    it('memetakan status dan memberi petunjuk untuk host yang belum dipercaya', () => {
      expect(byId(judge({ machines: [m('online')] }), 'machine:a1').status).toBe('connected');
      expect(byId(judge({ machines: [m('offline', 'Koneksi ditolak')] }), 'machine:a1')).toMatchObject({ status: 'disconnected', message: 'Koneksi ditolak' });
      expect(byId(judge({ machines: [m('untrusted', 'Host baru, belum dikonfirmasi')] }), 'machine:a1')).toMatchObject({ status: 'degraded', hint: expect.stringContaining('fingerprint') });
      expect(byId(judge({ machines: [m('unchecked')] }), 'machine:a1')).toMatchObject({ status: 'unverified', message: 'Belum dicek.' });
    });
  });
});
