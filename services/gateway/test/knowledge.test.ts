import { describe, expect, it } from 'vitest';
import { isPrivate, judgePrompt } from '../src/drift.js';
import { buildGraph, findDrift, findFacts, type Fact } from '../src/knowledge.js';

let n = 0;
const fact = (text: string, extra: Partial<Fact> = {}): Fact => ({ id: `f${++n}`, text, type: 'world', tags: [], entities: [], document_id: `dok-${n}.md`, sources: [], at: null, ...extra });
const FILLER = ['Kopi pagi diseduh di dapur', 'Rapat mingguan tim desain hari Senin', 'Sepeda merah parkir dekat gudang', 'Perpustakaan kota buka sampai sore'].map((t) => fact(t));

describe('pencarian kata', () => {
  const facts = [fact('Deploy workspace lewat Traefik'), fact('Traefik memakai sertifikat Let\'s Encrypt', { tags: ['infra'] }), fact('Café di pojok', { entities: ['Traefik Labs'] }), ...FILLER];
  it('semua kata harus ada, huruf besar dan aksen diabaikan', () => {
    expect(findFacts(facts, 'TRAEFIK deploy').map((f) => f.text)).toEqual(['Deploy workspace lewat Traefik']);
    expect(findFacts(facts, 'cafe')).toHaveLength(1);
    expect(findFacts(facts, 'traefik')).toHaveLength(3);
    expect(findFacts(facts, 'traefik', ['infra'])).toHaveLength(1);
    expect(findFacts(facts, '?? !!')).toEqual([]);
  });
});

describe('graf', () => {
  it('tiap garis punya bukti, dan tag umum bukan project', () => {
    const a = fact('Toko Bunga dijual lewat pasar, pakai skill deploy-project', { tags: ['toko-bunga', 'agent:claude', 'technical'], entities: ['Toko Bunga'], document_id: 'x/a.md' });
    const b = fact('Catatan tanpa hubungan', { document_id: 'x/b.md' });
    const o = fact('Kesimpulan gabungan', { type: 'observation', document_id: null, sources: [a.id, b.id] });
    const { nodes, edges } = buildGraph([a, b, o], { skills: ['deploy-project', 'deploy'], projects: ['demo'] });
    expect(nodes.map((x) => x.id).sort()).toEqual(['agent:claude', 'note:x/a.md', 'note:x/b.md', 'project:toko-bunga', 'skill:deploy-project']);
    expect(edges.map((e) => `${e.from} ${e.to}`).sort()).toEqual(['agent:claude project:toko-bunga', 'note:x/a.md agent:claude', 'note:x/a.md note:x/b.md', 'note:x/a.md project:toko-bunga', 'note:x/a.md skill:deploy-project']);
    for (const e of edges) { expect(e.evidence.length).toBeGreaterThan(0); expect(e.evidence.every((v) => [a.id, o.id].includes(v.memory_id))).toBe(true); }
  });
});

describe('drift', () => {
  const pairs = (...f: Fact[]) => findDrift([...FILLER, ...f]);
  it('dua catatan uji yang bertentangan terdeteksi', () => {
    expect(pairs(fact('Backup database Workspace disimpan selama 14 hari'), fact('Backup database Workspace disimpan selama 30 hari'))[0]?.reason).toContain('14 dan 30');
    expect(pairs(fact('Gudang Utara adalah gudang kering, bukan gudang dingin'), fact('Gudang Utara adalah jenis gudang dingin'))[0]?.reason).toContain('menyangkal');
    expect(pairs(fact('Repo workspace berstatus public di GitHub'), fact('Repo workspace berstatus private di GitHub'))[0]?.reason).toContain('berlawanan');
  });
  it('yang bukan pertentangan tidak ikut', () => {
    expect(pairs(fact('Backup database Workspace disimpan 14 hari'), fact('Backup database Workspace disimpan 14 hari di Hostinger'))).toEqual([]);
    expect(pairs(fact('Harga Sirup Contoh Rp90.000 untuk 700 ml'), fact('Harga Sirup Contoh Rp50.000 untuk 250 ml'))).toEqual([]);
    expect(pairs(fact('Batas memori server 8 GB'), fact('Durasi video promosi 30 detik'))).toEqual([]);
    expect(pairs(fact('Backup disimpan server utama 14 hari', { document_id: 'sama' }), fact('Backup disimpan server utama 30 hari', { document_id: 'sama' }))).toEqual([]);
  });
  it('prompt penilai menyamarkan token, dan catatan privat dikenali', () => {
    const [p] = pairs(fact(`Token deploy workspace aktif ghp_${'a1B2'.repeat(9)}`), fact('Token deploy workspace nonaktif sekarang'));
    expect(p).toBeTruthy(); expect(judgePrompt([p!])).not.toContain('ghp_');
    expect(isPrivate(fact('x', { tags: ['private-context'] }))).toBe(true); expect(isPrivate(fact('x', { tags: ['technical'] }))).toBe(false);
  });
});
