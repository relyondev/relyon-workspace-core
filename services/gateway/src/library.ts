import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { AppError } from './errors.js';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const MAX = 256 * 1024;
const ToolFile = z.object({ description: z.string(), command: z.array(z.string()).min(1), secrets: z.object({ project: z.string(), names: z.array(z.string()) }).optional() });
const MARKERS = { 'Claude Code': '.claude-plugin/plugin.json', Codex: '.codex-plugin/plugin.json', Antigravity: 'plugin.json' };

/** Reads the shared folder on every call, so a skill an agent adds shows up at once. */
export function createLibrary(root: string) {
  async function text(...parts: string[]): Promise<string | null> {
    try {
      // A link may not lead out of the library.
      const [base, file] = await Promise.all([realpath(root), realpath(join(root, ...parts))]);
      if (!file.startsWith(base + sep) || (await stat(file)).size > MAX) return null;
      return await readFile(file, 'utf8');
    } catch { return null; }
  }
  const names = async (kind: string) => (await readdir(join(root, kind)).catch(() => [])).filter((n) => NAME.test(n)).sort();
  const line = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 1024) : '');

  return {
    async list() {
      const skills = [];
      for (const name of await names('skills')) {
        const md = await text('skills', name, 'SKILL.md');
        if (md === null) continue;
        let meta: { description?: unknown } | null = null;
        try { meta = parse(md.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''); } catch { /* shown as incomplete below */ }
        const description = line(meta?.description);
        skills.push({ name, description, problem: description ? null : 'SKILL.md belum punya description yang terbaca' });
      }
      const plugins = [];
      for (const name of await names('plugins')) {
        const works: string[] = [];
        let description = '';
        for (const [harness, marker] of Object.entries(MARKERS)) {
          const json = await text('plugins', name, marker);
          if (json === null) continue;
          works.push(harness);
          try { description ||= line(JSON.parse(json).description); } catch { /* keep the plugin visible */ }
        }
        plugins.push({ name, description, harnesses: works, problem: works.length ? null : 'Tidak ada plugin.json yang dikenal' });
      }
      const tools = [];
      for (const name of await names('tools')) {
        const json = await text('tools', name, 'tool.json');
        if (json === null) continue;
        let tool: z.infer<typeof ToolFile> | null = null;
        try { tool = ToolFile.parse(JSON.parse(json)); } catch { /* reported below */ }
        tools.push({ name, description: tool?.description ?? '', needs: tool?.secrets?.names ?? [], problem: tool ? null : 'tool.json tidak valid' });
      }
      return { skills, plugins, tools };
    },
    async skill(name: string) {
      const content = NAME.test(name) ? await text('skills', name, 'SKILL.md') : null;
      if (content === null) throw new AppError('not_found', 'Skill tidak ditemukan.');
      return { name, content };
    },
  };
}
export type Library = ReturnType<typeof createLibrary>;
