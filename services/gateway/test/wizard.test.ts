import { describe, expect, it } from 'vitest';
import { parsePlan, planPrompt } from '../src/wizard.js';

const block = (x: unknown) => `Ini rencananya.\n\`\`\`json\n${JSON.stringify(x)}\n\`\`\`\n`;
const s = (id: string, parent: string | null, extra: object = {}) => ({ id, title: `T ${id}`, body: `Kerjakan ${id}`, agent: 'claude', parent, ...extra });

describe('rencana wizard', () => {
  it('membaca blok json terakhir dan merapikan ID, agent, dan parent', () => {
    const out = parsePlan(block({ steps: [s('lama', null)] }) + block({ steps: [s('Riset Awal', null), s('B', 'Riset Awal', { agent: 'codex' }), s('C', 'Riset Awal', { agent: 'gemini' })] }));
    expect(out.problem).toBeNull();
    expect(out.steps.map((x) => [x.id, x.agent, x.parent])).toEqual([['s1', 'claude', null], ['s2', 'codex', 's1'], ['s3', null, 's1']]);
  });
  it('json tanpa blok kode tetap terbaca', () => expect(parsePlan(`Siap. {"steps":[${JSON.stringify(s('a', null))}]} Selesai.`).steps).toHaveLength(1));
  it('menolak rencana yang tidak bisa dijalankan dengan alasan', () => {
    const why = (x: unknown) => parsePlan(block(x)).problem;
    expect(parsePlan('tidak ada rencana').problem).toContain('tidak memberi rencana');
    expect(why({ steps: [] })).toContain('tidak memberi rencana');
    expect(why({ steps: Array.from({ length: 11 }, (_, i) => s(`x${i}`, i ? 'x0' : null)) })).toContain('maksimal 10');
    expect(why({ steps: [s('a', null), s('a', null)] })).toContain('kembar');
    expect(why({ steps: [s('a', null, { body: ' ' })] })).toContain('perintah');
    expect(why({ steps: [s('a', null), s('b', null)] })).toContain('satu langkah awal');
    expect(why({ steps: [s('a', null), s('b', 'zz')] })).toContain('induk yang tidak ada');
    expect(why({ steps: [null] })).toContain('tanpa ID');
  });
  it('prompt melarang mengerjakan permintaannya', () => expect(planPrompt('Bikin X')).toMatch(/Jangan mengerjakan[\s\S]*Bikin X/));
});
