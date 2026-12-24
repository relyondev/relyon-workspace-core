/** Fungsi murni di atas potret memory: pencarian kata, graf hubungan, dan pendeteksi catatan yang bertentangan. */
export type Fact = { id: string; text: string; type: string; tags: string[]; entities: string[]; document_id: string | null; sources: string[]; at: string | null };
export type Evidence = { memory_id: string; text: string };
export type GraphNode = { id: string; kind: 'note' | 'project' | 'skill' | 'agent'; label: string; links: number };
export type GraphEdge = { from: string; to: string; count: number; reason: string; evidence: Evidence[] };
export type DriftPair = { key: string; reason: string; score: number; a: Fact; b: Fact };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
const slug = (s: string) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const words = (s: string) => norm(s).match(/[\p{L}\p{N}][\p{L}\p{N}._-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu) ?? [];

// --- pencarian kata -------------------------------------------------------------------------------------------
/** Semua kata harus ada. Kata yang jarang, frasa utuh, dan catatan yang lebih pendek naik ke atas. */
export function findFacts(facts: Fact[], query: string, tags: string[] = [], limit = 50): Fact[] {
  const terms = [...new Set(words(query))];
  if (!terms.length) return [];
  const pool = facts.filter((f) => tags.every((t) => f.tags.includes(t))).map((f) => ({ f, hay: norm(`${f.text} ${f.entities.join(' ')} ${f.document_id ?? ''}`) }));
  const rarity = new Map(terms.map((t) => [t, Math.log(1 + pool.length / (1 + pool.filter((p) => p.hay.includes(t)).length))]));
  const phrase = norm(query.trim());
  return pool.filter((p) => terms.every((t) => p.hay.includes(t))).map(({ f, hay }) => {
    const own = new Set(words(hay));
    const score = terms.reduce((n, t) => n + rarity.get(t)! * (own.has(t) ? 2 : 1), 0) + (hay.includes(phrase) ? 2 : 0) - Math.log10(f.text.length + 10) * 0.3;
    return { f, score };
  }).sort((x, y) => y.score - x.score || x.f.id.localeCompare(y.f.id)).slice(0, limit).map((x) => x.f);
}

/** Untuk prompt panjang: catatan yang berbagi beberapa kata jarang dengan teksnya. Tidak perlu semua kata cocok. */
export function relevantFacts(facts: Fact[], text: string, limit = 5, minShared = 2): Fact[] {
  const terms = new Set(words(text).filter((w) => w.length > 2 && !STOP.has(w)));
  const items = facts.map((f) => ({ f, own: new Set(words(f.text)) }));
  const spread = new Map([...terms].map((t) => [t, items.filter((x) => x.own.has(t)).length]));
  const rare = Math.max(5, facts.length * 0.03);
  return items.map(({ f, own }) => {
    const hit = [...terms].filter((t) => own.has(t) && spread.get(t)! <= rare);
    return { f, hits: hit.length, score: hit.reduce((n, t) => n + Math.log(1 + facts.length / spread.get(t)!), 0) / Math.sqrt(8 + own.size) };
  }).filter((x) => x.hits >= minShared).sort((a, b) => b.score - a.score || a.f.id.localeCompare(b.f.id)).slice(0, limit).map((x) => x.f);
}

// --- graf -----------------------------------------------------------------------------------------------------
// Tag yang menjelaskan jenis catatan, bukan nama project.
const GENERIC = new Set(['memory', 'template', 'technical', 'projects', 'persona', 'preferences', 'personal', 'internal', 'billing', 'design-system', 'knowledge-base', 'private-context', 'private-work', 'attachment-reference']);

/**
 * Project diambil dari project di task, dan dari tag yang juga muncul sebagai nama di isi catatan (toko-bunga dan
 * "Toko Bunga"). Tiap garis hanya dibuat kalau ada memory yang membuktikannya, dan buktinya ikut dikirim.
 */
export function buildGraph(facts: Fact[], opts: { skills?: string[]; projects?: string[] } = {}): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const named = new Map<string, string>();
  for (const f of facts) for (const e of f.entities) if (/\p{Lu}/u.test(e) && !named.has(slug(e))) named.set(slug(e), e);
  const projects = new Map((opts.projects ?? []).map((p) => [p, named.get(p) ?? p]));
  for (const t of new Set(facts.flatMap((f) => f.tags))) if (!t.includes(':') && !GENERIC.has(t) && named.has(t)) projects.set(t, named.get(t)!);
  const skills = (opts.skills ?? []).map((name) => ({ name, re: new RegExp(`(?<![\\p{L}\\p{N}_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`, 'iu') }));

  const nodes = new Map<string, GraphNode>(); const edges = new Map<string, GraphEdge>();
  const node = (kind: GraphNode['kind'], key: string, label: string) => { const id = `${kind}:${key}`; if (!nodes.has(id)) nodes.set(id, { id, kind, label, links: 0 }); return id; };
  const link = (from: string, to: string, reason: string, f: Fact) => {
    const key = `${from}\n${to}`;
    const e = edges.get(key) ?? { from, to, count: 0, reason, evidence: [] };
    e.count++;
    if (e.evidence.length < 3) e.evidence.push({ memory_id: f.id, text: clip(f.text, 240) });
    edges.set(key, e);
  };
  const note = (doc: string) => node('note', doc, doc.split('/').at(-1) || doc);
  const byId = new Map(facts.map((f) => [f.id, f]));
  for (const f of facts) {
    const ents = new Set(f.entities.map(slug));
    const mine = [...projects].filter(([p]) => f.tags.includes(p) || ents.has(p));
    const agents = f.tags.filter((t) => t.startsWith('agent:')).map((t) => t.slice(6));
    if (f.document_id) {
      for (const [p, label] of mine) link(note(f.document_id), node('project', p, label), 'Catatan ini membahas project-nya', f);
      for (const a of agents) link(note(f.document_id), node('agent', a, a), 'Catatan ini berasal dari agent-nya', f);
      for (const s of skills) if (s.re.test(f.text)) link(note(f.document_id), node('skill', s.name, s.name), 'Catatan ini menyebut skill-nya', f);
    }
    for (const a of agents) for (const [p, label] of mine) link(node('agent', a, a), node('project', p, label), 'Agent mencatat soal project-nya', f);
    // Observasi yang disimpulkan Hindsight dari beberapa catatan menghubungkan catatan-catatan itu.
    const docs = [...new Set(f.sources.map((s) => byId.get(s)?.document_id).filter((d): d is string => !!d))].sort();
    for (let i = 0; i < docs.length; i++) for (let j = i + 1; j < docs.length; j++) link(note(docs[i]!), note(docs[j]!), 'Hindsight menyimpulkan satu hal dari keduanya', f);
  }
  for (const e of edges.values()) { nodes.get(e.from)!.links++; nodes.get(e.to)!.links++; }
  return { nodes: [...nodes.values()].sort((a, b) => b.links - a.links || a.id.localeCompare(b.id)), edges: [...edges.values()] };
}

// --- drift ----------------------------------------------------------------------------------------------------
const STOP = new Set('dan atau yang di ke dari untuk dengan pada adalah ini itu juga akan oleh sebagai dalam the a an of to in on for and or is are was were be been by with as at from that this it its has have had when involving which'.split(' '));
const NEGATION = /\b(tidak|bukan|belum|jangan|nggak|gak|tanpa|dilarang|not|never|no longer|cannot|isn't|doesn't|don't|without|disabled|removed|dihapus|dimatikan|nonaktif)\b/iu;
const OPPOSITES: [RegExp, RegExp][] = [
  [/\b(aktif|menyala|enabled|running|active)\b/iu, /\b(nonaktif|mati|dimatikan|disabled|stopped|inactive)\b/iu], [/\b(public|publik)\b/iu, /\b(private|privat)\b/iu],
  [/\b(wajib|harus|required|must)\b/iu, /\b(opsional|optional|boleh)\b/iu], [/\b(selalu|always)\b/iu, /\b(jangan|never)\b/iu], [/\b(terang|light)\b/iu, /\b(gelap|dark)\b/iu],
];
/** Angka beserta satuannya: "Rp300.000", "330 ml", "8 GB". Tanggal dan versi tidak dianggap klaim yang bertentangan. */
function amounts(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const plain = text.replace(/\b\d{4}-\d{2}-\d{2}(T[\d:.Z+-]+)?\b|\b\d{1,2}:\d{2}\b|\bv?\d+\.\d+\.\d+\S*/g, ' ');
  for (const m of plain.matchAll(/(Rp|IDR|\$|port)?\s?(\d[\d.,]*)\s?(%|[a-z]{1,8})?/giu)) {
    const unit = m[1] ? m[1].toLowerCase() : /^(%|ml|l|gr?|kg|gb|gib|mb|mib|jam|menit|detik|hari|bulan|tahun|hours?|minutes?|seconds?|days?|months?|years?|core|cpu|vcpu)$/i.test(m[3] ?? '') ? m[3]!.toLowerCase() : null;
    if (unit) out.set(unit, (out.get(unit) ?? new Set()).add(m[2]!.replace(/[.,]+$/, '').replace(/[.,](?=\d{3}\b)/g, '')));
  }
  return out;
}

/**
 * Kandidat: dua catatan dari dokumen berbeda yang membahas hal yang sama (nama yang sama dan kata yang mirip) tapi
 * berbeda angka, berlawanan, atau salah satunya menyangkal. Ini penyaring kata, bukan penilaian: hasilnya
 * "kemungkinan", dan yang memutuskan agent penilai atau Mike.
 */
export function findDrift(facts: Fact[], limit = 100): DriftPair[] {
  const items = facts.filter((f) => f.document_id && f.type !== 'observation').map((f) => {
    const all = words(f.text).filter((w) => !STOP.has(w));
    return { f, core: new Set(all.filter((w) => !/\d/.test(w) && w.length > 2 && !NEGATION.test(w))), amounts: amounts(f.text), negative: NEGATION.test(f.text), ents: new Set(f.entities.map(slug)) };
  }).filter((x) => x.core.size >= 3);
  const spread = new Map<string, number>();
  for (const x of items) for (const w of x.core) spread.set(w, (spread.get(w) ?? 0) + 1);
  const weight = (w: string) => Math.log(1 + items.length / spread.get(w)!);
  // Hanya pasangan yang berbagi kata yang tidak umum yang dibandingkan, supaya tidak menghitung semua pasangan.
  const index = new Map<string, number[]>();
  items.forEach((x, i) => { for (const w of x.core) if (spread.get(w)! <= 80) index.set(w, [...(index.get(w) ?? []), i]); });
  const checked = new Set<number>(); const out: DriftPair[] = [];
  for (const list of index.values()) for (let p = 0; p < list.length; p++) for (let q = p + 1; q < list.length; q++) {
    const i = list[p]!; const j = list[q]!; const id = i * items.length + j;
    if (checked.has(id)) continue;
    checked.add(id);
    const x = items[i]!; const y = items[j]!;
    if (x.f.document_id === y.f.document_id) continue;
    let shared = 0; let total = 0;
    for (const w of new Set([...x.core, ...y.core])) { const v = weight(w); total += v; if (x.core.has(w) && y.core.has(w)) shared += v; }
    const score = shared / total;
    if (score < 0.35) continue;
    let reason: string | null = null;
    // Dua satuan berbeda sekaligus (harga dan ukuran botol) berarti hal yang berbeda, bukan pertentangan.
    const differ = [...x.amounts].filter(([unit, a]) => { const o = y.amounts.get(unit); return o && ![...a].some((n) => o.has(n)); });
    if (differ.length > 1) continue;
    if (differ[0]) reason = `Angkanya beda (${differ[0][0]}): ${[...differ[0][1]].join(', ')} dan ${[...y.amounts.get(differ[0][0])!].join(', ')}`;
    if (!reason) for (const [l, r] of OPPOSITES) if ((l.test(x.f.text) && !r.test(x.f.text) && r.test(y.f.text) && !l.test(y.f.text)) || (r.test(x.f.text) && !l.test(x.f.text) && l.test(y.f.text) && !r.test(y.f.text))) { reason = 'Pernyataannya berlawanan'; break; }
    if (!reason && x.negative !== y.negative) reason = 'Salah satunya menyangkal';
    if (reason) { const [a, b] = x.f.id < y.f.id ? [x.f, y.f] : [y.f, x.f]; out.push({ key: `${a.id}|${b.id}`, reason, score: Math.round(score * 100) / 100, a, b }); }
  }
  return out.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key)).slice(0, limit);
}
