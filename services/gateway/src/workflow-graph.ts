import type { Agent } from './tasks.js';

/**
 * Alur kerja sebagai pohon: satu langkah awal, tiap langkah lain punya tepat satu induk.
 * Bentuk ini sengaja dipilih supaya kanvas tidak bisa menyimpan sesuatu yang tidak bisa dijalankan.
 * Aturannya (satu langkah awal, semua langkah tersambung, satu induk per langkah, daftar masalah
 * sebagai penolakan) diadaptasi dari lib/workflow-graph.ts di FounderOS (MIT, lihat licenses/README.md).
 */
export const MAX_STEPS = 20;

export type Step = { id: string; title: string; body: string; agent: Agent | null; parent: string | null };

export function childrenOf(steps: Step[], id: string): Step[] {
  return steps.filter((s) => s.parent === id);
}

/** Langkah dari akar ke bawah, satu tingkat demi satu tingkat. Yang tidak tersambung tidak ikut. */
export function order(steps: Step[]): Step[] {
  const roots = steps.filter((s) => s.parent === null);
  if (roots.length !== 1) return [];
  const out: Step[] = [];
  const seen = new Set<string>();
  const queue = [roots[0]!];
  while (queue.length) {
    const s = queue.shift()!;
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
    queue.push(...childrenOf(steps, s.id));
  }
  return out;
}

export function descendantsOf(steps: Step[], id: string): string[] {
  const out: string[] = [];
  const queue = childrenOf(steps, id);
  while (queue.length) {
    const s = queue.shift()!;
    if (out.includes(s.id)) continue;
    out.push(s.id);
    queue.push(...childrenOf(steps, s.id));
  }
  return out;
}

/** Daftar alasan alur ini tidak bisa disimpan. Kosong berarti sah. */
export function validateSteps(steps: Step[]): string[] {
  if (!steps.length) return ['Alur butuh minimal satu langkah.'];
  const problems: string[] = [];
  if (steps.length > MAX_STEPS) problems.push(`Satu alur maksimal ${MAX_STEPS} langkah.`);
  const ids = new Set<string>();
  for (const s of steps) {
    if (ids.has(s.id)) problems.push(`ID langkah dobel: ${s.id}.`);
    ids.add(s.id);
  }
  if (problems.length) return problems;
  for (const s of steps) if (s.parent !== null && !ids.has(s.parent)) problems.push(`Langkah "${s.title}" menunjuk induk yang tidak ada.`);
  const roots = steps.filter((s) => s.parent === null);
  if (roots.length !== 1) problems.push(roots.length ? `Hanya boleh satu langkah awal, sekarang ada ${roots.length}: ${roots.map((r) => r.title).join(', ')}.` : 'Alur belum punya langkah awal.');
  if (problems.length) return problems;
  const reached = new Set(order(steps).map((s) => s.id));
  const lost = steps.filter((s) => !reached.has(s.id));
  if (lost.length) problems.push(`Langkah tidak tersambung ke langkah awal: ${lost.map((s) => s.title).join(', ')}.`);
  return problems;
}
