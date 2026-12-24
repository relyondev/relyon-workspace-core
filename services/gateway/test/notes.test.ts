import { describe, expect, it } from 'vitest';
import { relevantFacts, type Fact } from '../src/knowledge.js';
import { checkNote, parseNotes, shareable } from '../src/notes.js';

const fact = (id: string, text: string, tags: string[] = []): Fact => ({ id, text, type: 'world', tags, entities: [], document_id: id, sources: [], at: null });

describe('aturan simpan (4.3)', () => {
  // Nilai palsu dirakit saat tes jalan, supaya tidak ada yang mirip secret di repo.
  const fake = 'aB3'.repeat(12);
  it('secret palsu ditolak dalam berbagai bentuk', () => {
    for (const t of [`Token deploy ghp_${fake}`, `Kunci sk-${fake}`, `Password server adalah rahasia${123}`, `kata sandi: kucing${99}`, `PIN = ${4321}`, `DB di postgres://admin:${'x'.repeat(9)}@db/toko`, `Header Bearer ${fake}`, `Nilainya ${fake}`, `Token ws_${fake}`, `Password\u200B server = rahasia${123}`]) expect(checkNote(t), t).toBe('Mirip secret');
  });
  it('data pelanggan dan urusan pribadi ditolak', () => {
    expect(checkNote('Kontak budi@contoh.test untuk retur')).toContain('email');
    for (const t of ['Hubungi 0812-3456-7890', 'Hubungi +62 812 3456 7890', 'Hubungi 081234567890']) expect(checkNote(t), t).toContain('telepon');
    expect(checkNote('NIK 3201010101010001 sudah dicek')).toContain('identitas');
    expect(checkNote('Kirim ke Jl. Contoh Raya No. 12')).toContain('alamat');
    expect(checkNote('Pelanggan bernama Budi minta retur')).toContain('pelanggan');
    expect(checkNote('Istri Mike ulang tahun bulan depan')).toContain('pribadi');
  });
  it('keputusan dan fakta teknis yang wajar lolos', () => {
    for (const t of ['Deploy memakai port 4100 dan Postgres 16', 'Password disimpan di menu Secrets, bukan di .env', 'Token sesi berlaku 30 hari', 'Commit 3f929aea2abab54d29c71ec2a28e881f25b1e691 sudah live', 'API pelanggan memakai pagination 50 baris', 'Rilis 2026-12-24 pukul 18:30 memakai image v1.2.3', 'Halaman checkout pindah ke /jalan/baru']) expect(checkNote(t), t).toBeNull();
  });
  it('catatan lama yang privat atau melanggar tidak diberikan ke agent', () => {
    expect(shareable(fact('a', 'Deploy lewat Traefik'))).toBe(true);
    expect(shareable(fact('b', 'Deploy lewat Traefik', ['private-context']))).toBe(false);
    expect(shareable(fact('c', 'Hubungi budi@contoh.test'))).toBe(false);
  });
});

describe('baris INGAT dan catatan relevan', () => {
  it('membaca beberapa gaya penulisan, dan mengabaikan kalimat biasa', () => {
    expect(parseNotes('Selesai.\nINGAT keputusan: Pakai Postgres\n- **INGAT fakta:** Port 4100\nGue INGAT fakta: bukan ini\nINGAT lain: bukan\nRingkasan')).toEqual([{ kind: 'keputusan', text: 'Pakai Postgres' }, { kind: 'fakta', text: 'Port 4100' }]);
  });
  it('mengutamakan kata jarang, dan satu kata umum tidak cukup', () => {
    const pool = [...Array.from({ length: 30 }, (_, i) => fact(`u${i}`, `Catatan server nomor ${i}`)), fact('x', 'Logo toko bunga memakai warna hijau zaitun')];
    expect(relevantFacts(pool, 'Tolong ganti logo di halaman toko, server tetap').map((f) => f.id)).toEqual(['x']);
    expect(relevantFacts(pool, 'Catatan server')).toEqual([]);
  });
});
