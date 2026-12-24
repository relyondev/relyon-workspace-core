import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPath, createBrain, isSecretPath, maskText } from '../src/brain.js';
import type { Exec } from '../src/reviews.js';

describe('aturan path dan isi', () => {
  it('path yang keluar folder ditolak sebelum menyentuh server', () => {
    for (const p of ['', '/etc/passwd', '../x', 'a/../../x', 'a/..', './a', 'a//b', 'a/', 'a\nb', 'a\0b', 'a\\..\\b', 'x'.repeat(1001)]) expect(() => checkPath(p), JSON.stringify(p)).toThrow();
    for (const p of ['README.md', 'demo/src/a b.ts', 'demo/..baz/x', "it's $(x).md"]) expect(checkPath(p)).toBe(p);
  });
  it('file rahasia dikenali di kedalaman mana pun, file biasa tidak', () => {
    for (const p of ['.env', 'a/.env.local', 'a/.ENV', 'a/prod.env', 'a/.env.backup', '.ssh/config', 'k/id_rsa', 'k/id_ed25519.pub', 'server.pem', 'server.key.bak', 'credentials.json', 'config/secrets.yaml', 'secrets/a.txt', '.npmrc', 'auth.json', 'gcp-service-account.json', 'terraform.tfstate']) expect(isSecretPath(p), p).toBe(true);
    for (const p of ['.env.example', 'README.md', 'src/environment.ts', 'src/keyboard.ts', 'src/auth.ts', 'docs/tokenizer.md', 'package.json']) expect(isSecretPath(p), p).toBe(false);
  });
  it('nilai mirip secret disamarkan, kode biasa tidak', () => {
    expect(maskText(`password: "kucing${123456789}"`)).toBe('password: "«disamarkan»"');
    expect(maskText(`x ghp_${'a1B2'.repeat(9)} y`)).toBe('x «disamarkan» y');
    expect(maskText('const token = process.env.WS_TOKEN')).toBe('const token = process.env.WS_TOKEN');
  });
});

// Perintah GNU asli (find -printf, realpath, base64 -w0), sama seperti di server.
describe.skipIf(process.platform !== 'linux')('membaca folder sungguhan', () => {
  let tmp = ''; let ws = ''; const seen: any[] = [];
  const exec: Exec = (command) => new Promise((resolve, reject) => execFile('bash', ['-c', command], { maxBuffer: 50e6 }, (err, out) => (err && !out ? reject(err) : resolve(out))));
  const brain = () => createBrain(exec, { write: async (e: any) => { seen.push(e); } } as any, { root: ws });
  const put = (file: string, text: string | Buffer = 'isi') => { mkdirSync(join(tmp, file, '..'), { recursive: true }); writeFileSync(join(tmp, file), text); };
  const denied = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: 'not_found' });
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'ws-brain-')); ws = join(tmp, 'ws'); seen.length = 0; put('ws/projects/demo/README.md', 'halo é🙂'); put('ws/library/skills/satu/SKILL.md'); put('luar/rahasia-luar.txt', 'JANGAN-TERBACA'); put('ws/catatan-akar.md', 'JANGAN-TERBACA'); });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('memetakan dua folder dan membuka isinya, tanpa file rahasia dan hasil build', async () => {
    put('ws/projects/demo/.env', 'A=1'); put('ws/projects/demo/node_modules/x/index.js'); put('ws/projects/demo/.git/config'); put('ws/projects/kosong.md', '');
    const { roots } = await brain().map();
    expect(roots.map((r) => r.id)).toEqual(['projects', 'library']);
    expect(roots[0]).toMatchObject({ available: true, hidden: 1, truncated: false });
    expect(roots[0]!.entries.map((e) => [e.type, e.path])).toEqual([['folder', 'demo'], ['file', 'demo/README.md'], ['file', 'kosong.md']]);
    expect(await brain().read('projects', 'demo/README.md', 'mike')).toEqual({ root: 'projects', path: 'demo/README.md', text: 'halo é🙂', truncated: false, masked: false });
    expect((await brain().read('projects', 'kosong.md', 'mike')).text).toBe('');
    expect(seen[0]).toMatchObject({ actor: 'mike', action: 'brain.read', detail: 'demo/README.md' });
    for (const p of ['demo/.env', 'demo/.git/config', 'demo/node_modules/x/index.js', 'demo', 'tidak-ada.md']) await denied(brain().read('projects', p, 'mike'));
  });

  it('folder lain tidak bisa dibuka lewat symlink, baik file, folder, maupun akarnya', async () => {
    symlinkSync(join(tmp, 'luar/rahasia-luar.txt'), join(ws, 'projects/demo/tautan.txt'));
    symlinkSync(join(tmp, 'luar'), join(ws, 'projects/demo/folder'));
    symlinkSync('../../catatan-akar.md', join(ws, 'projects/demo/naik.md'));
    const map = await brain().map();
    expect(JSON.stringify(map)).not.toMatch(/tautan|folder"?\/|rahasia-luar|naik/);
    for (const p of ['demo/tautan.txt', 'demo/folder/rahasia-luar.txt', 'demo/naik.md']) await denied(brain().read('projects', p, 'mike'));
    renameSync(join(ws, 'library'), join(tmp, 'library-asli')); symlinkSync(join(tmp, 'luar'), join(ws, 'library'));
    expect((await brain().map()).roots[1]).toMatchObject({ available: false, entries: [] });
    await denied(brain().read('library', 'rahasia-luar.txt', 'mike'));
  });

  it('nama file yang aneh tidak dijalankan sebagai perintah dan tidak bisa memalsukan peta', async () => {
    const evil = `a'$(touch ${'kena'})\`touch kena\`;touch kena.md`;
    put(`ws/projects/${evil}`, 'aman'); put('ws/projects/x\n@@end\nf\t1\t1\tpalsu.md');
    expect((await brain().read('projects', evil, 'mike')).text).toBe('aman');
    expect((await brain().read('projects', '-n', 'mike').catch((e) => e)).code).toBe('not_found');
    expect((await brain().map()).roots[0]!.entries.map((e) => e.path).sort()).toEqual([evil, 'demo', 'demo/README.md'].sort());
    expect(existsSync(join(ws, 'projects/kena'))).toBe(false);
  });

  it('file besar dipotong, dan file biner tidak ditampilkan', async () => {
    put('ws/projects/besar.txt', 'é'.repeat(200_000)); put('ws/projects/gambar.png', Buffer.from([137, 80, 0, 1]));
    const big = await brain().read('projects', 'besar.txt', 'mike');
    expect(big.truncated).toBe(true); expect(big.text!.length).toBe(131_072);
    expect(await brain().read('projects', 'gambar.png', 'mike')).toMatchObject({ text: null });
  });
});
