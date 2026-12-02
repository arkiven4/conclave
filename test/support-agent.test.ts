import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataPath } from '../src/config/instance.js';
import { createSupportService, goesLive, worktreeDir } from '../src/agents/support.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf-8' }).trim();
const until = async (fn: () => Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 50));
};

describe('support agent', () => {
  let repo: string;
  let restarts: string[];
  let checksOk: boolean;
  const make = () =>
    createSupportService({
      repo,
      startSession: async () => 'sess-1',
      send: async () => {},
      stopSession: async () => {},
      checks: () => [['sh', ['-c', checksOk ? 'echo fine' : 'echo broken; exit 1']]],
      build: null,
      restart: async (_id, commit) => void restarts.push(commit),
    });

  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'support-repo-'));
    git(repo, 'init', '-q', '-b', 'main');
    await fs.mkdir(join(repo, 'src/web/public'), { recursive: true });
    await fs.writeFile(join(repo, 'src/a.ts'), 'export const a = 1;\n');
    await fs.writeFile(join(repo, 'src/web/public/p.js'), 'x();\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'base');
    restarts = [];
    checksOk = true;
  });

  it('works in a worktree, checks, applies with a restart, then undoes', async () => {
    const s = make();
    const t = await s.create('make a two');
    expect(t.state).toBe('working');
    expect(t.sessionId).toBe('sess-1');
    await fs.writeFile(join(worktreeDir(t.id), 'src/a.ts'), 'export const a = 2;\n');
    // the live tree is untouched until Apply
    expect(await fs.readFile(join(repo, 'src/a.ts'), 'utf-8')).toContain('a = 1');

    await s.check(t.id);
    await until(async () => (await s.get(t.id)).state !== 'checking');
    const ready = await s.get(t.id);
    expect(ready.state).toBe('ready');
    expect(ready.files).toEqual(['src/a.ts']);
    expect(ready.goesLive).toBe('restart');

    const applied = await s.apply(t.id);
    expect(applied.state).toBe('restarting');
    expect(restarts).toEqual([ready.commit]);
    expect(await fs.readFile(join(repo, 'src/a.ts'), 'utf-8')).toContain('a = 2');

    // the restart helper reports success; Undo reverts with a new commit (never a reset)
    await fs.writeFile(dataPath('support', `result-${t.id}.json`), JSON.stringify({ id: t.id, ok: true }));
    await s.recover();
    expect((await s.get(t.id)).state).toBe('applied');
    const undone = await s.undo(t.id);
    expect(undone.state).toBe('undone');
    expect(await fs.readFile(join(repo, 'src/a.ts'), 'utf-8')).toContain('a = 1');
    expect(git(repo, 'log', '--format=%s').split('\n')).toHaveLength(3);
  });

  it.each(['node_modules', 'node_modules/'])(
    'checks with "%s" in .gitignore and never commits the link',
    async (line) => {
      await fs.writeFile(join(repo, '.gitignore'), line + '\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'ignore');
      const s = make();
      const t = await s.create('make a two');
      await fs.writeFile(join(worktreeDir(t.id), 'src/a.ts'), 'export const a = 2;\n');
      await s.check(t.id);
      await until(async () => (await s.get(t.id)).state !== 'checking');
      expect(await s.get(t.id)).toMatchObject({ state: 'ready', files: ['src/a.ts'] });
    }
  );

  it('refuses Apply while checks fail', async () => {
    checksOk = false;
    const s = make();
    const t = await s.create('break it');
    await fs.writeFile(join(worktreeDir(t.id), 'src/a.ts'), 'oops\n');
    await s.check(t.id);
    await until(async () => (await s.get(t.id)).state !== 'checking');
    const failed = await s.get(t.id);
    expect(failed.state).toBe('failed');
    expect(failed.log).toContain('broken');
    await expect(s.apply(t.id)).rejects.toThrow(/checks first/);
    expect(await fs.readFile(join(repo, 'src/a.ts'), 'utf-8')).toContain('a = 1');
    expect((await s.discard(t.id)).state).toBe('discarded');
  });

  it('applies a browser-only change without a restart', async () => {
    const s = make();
    const t = await s.create('fix page');
    await fs.writeFile(join(worktreeDir(t.id), 'src/web/public/p.js'), 'y();\n');
    await s.check(t.id);
    await until(async () => (await s.get(t.id)).state !== 'checking');
    expect((await s.apply(t.id)).state).toBe('applied');
    expect(restarts).toEqual([]);
  });

  it('goesLive', () => {
    expect(goesLive(['src/web/public/conclave/app.js'])).toBe('reload');
    expect(goesLive(['src/web/public/x.js', 'src/a.ts'])).toBe('restart');
  });
});
