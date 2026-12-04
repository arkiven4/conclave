/**
 * @fileoverview Support agent (BRAINSTORM W): the user asks for a fix or a feature in plain words, an
 * agent changes Conclave's own source in a git worktree, Conclave runs the checks, and the change goes
 * live only when the user clicks Apply.
 *
 * - A ticket = one request = one worktree `<data>/support/wt/<id>` on branch `support/<id>`, cut from
 *   the live checkout's HEAD. The agent never touches the live tree.
 * - Check: everything in the worktree is committed as ONE commit (so Undo is one `git revert`), then
 *   typecheck, lint of the changed files, and the tests related to them run there.
 * - Apply: the live branch must still be the one the ticket started from; the worktree is rebased onto
 *   it when it moved (and checked again). Then a fast-forward merge (git refuses when a local edit in
 *   the live tree is in the way, which is the safe answer), a build when the server runs from `dist/`,
 *   and a restart unless only browser files changed. The restart goes through a detached helper
 *   (`scripts/support-restart.mjs`) that reverts the commit and starts the old build again when the
 *   new server does not answer within 60 s.
 * - Undo = `git revert` of that commit, then the same build/restart. Never `reset`: the live tree is
 *   shared with other sessions, and a revert keeps every later commit.
 * - Commits stay local (human decision): nothing here pushes.
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dataPath } from '../config/instance.js';
import { gitNonInteractiveEnv } from '../git-clone.js';
import { gitSpawnAllowed } from '../utils/git-availability.js';
import { AgentStoreError, readJsonFile, writeFileAtomic } from './agent-store.js';
import { listDocs, putDoc } from './conclave-db.js';

const run = promisify(execFile);

export type TicketState =
  | 'working' // the agent is on it
  | 'checking'
  | 'ready' // checks passed, waiting for Apply
  | 'failed' // checks failed (see `log`)
  | 'applying'
  | 'restarting'
  | 'applied'
  | 'undone'
  | 'rolled-back' // applied, the new server did not start, reverted by the helper
  | 'discarded';

export interface Ticket {
  id: string;
  request: string;
  state: TicketState;
  branch: string;
  /** Coding agent CLI mode (e.g. 'claude', 'codex', 'agy', 'opencode'). */
  mode?: string;
  /** Display label of the selected agent or CLI. */
  agentName?: string;
  /** Live branch the ticket started from and must merge back into. */
  liveBranch: string;
  base: string;
  sessionId?: string;
  /** The single commit made at check time. */
  commit?: string;
  /** The commit that undid it (Undo or rollback). */
  revert?: string;
  files?: string[];
  /** Tail of the check / apply output. */
  log?: string;
  /** What the user has to do to see it: 'restart', 'reload' or nothing yet. */
  goesLive?: 'restart' | 'reload';
  createdAt: number;
  updatedAt: number;
}

export interface SupportCreateOptions {
  mode?: string;
  model?: string;
  agentName?: string;
}

export interface SupportDeps {
  /** The live checkout (the folder holding package.json and .git). */
  repo: string;
  /** Start the agent session in `dir` with the first prompt; returns its session id. */
  startSession(dir: string, prompt: string, name: string, opts?: SupportCreateOptions): Promise<string>;
  send(sessionId: string, text: string): Promise<void>;
  stopSession(sessionId: string): Promise<void>;
  /** Commands run in the worktree; each must exit 0. Injected by tests. */
  checks?(dir: string, files: string[]): Array<[string, string[]]>;
  /** Build the live tree (null = the server runs from source, nothing to build). */
  build?: (() => Promise<void>) | null;
  /** Hand over to the restart helper and stop this server. */
  restart(ticketId: string, commit: string): Promise<void>;
  now?: () => number;
}

const TICKET_ID = /^sp-[a-z0-9]{6,14}$/;
const LOG_TAIL = 6000;
const CHECK_TIMEOUT_MS = 15 * 60_000;

export const worktreeDir = (id: string) => dataPath('support', 'wt', id);

/** Folder of this checkout, found from the running file (dist/index.js or src/agents/support.ts). */
export function findRepoRoot(from = dirname(fileURLToPath(import.meta.url))): string | null {
  for (let dir = from, i = 0; i < 6; i++, dir = dirname(dir)) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg) && existsSync(join(dir, '.git'))) {
      try {
        if (JSON.parse(readFileSync(pkg, 'utf-8')).name === 'conclave') return dir;
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function git(cwd: string, args: string[], timeout = 120_000): Promise<string> {
  if (!gitSpawnAllowed()) throw new AgentStoreError('git is not installed', 'refused');
  const { stdout } = await run('git', args, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, env: gitNonInteractiveEnv() });
  return stdout.trim();
}

function tail(text: string): string {
  return text.length > LOG_TAIL ? '…' + text.slice(-LOG_TAIL) : text;
}

function errText(err: unknown): string {
  const e = err as { stdout?: string; stderr?: string; message?: string };
  return [e.stdout, e.stderr].filter(Boolean).join('\n').trim() || e.message || String(err);
}

/** Browser files only: the next page load picks them up, no restart (cache-busting is per mtime). */
export function goesLive(files: string[]): 'restart' | 'reload' {
  return files.length > 0 && files.every((f) => f.startsWith('src/web/public/')) ? 'reload' : 'restart';
}

/** Typecheck, lint of the changed TypeScript, the tests related to the changed files. */
export function defaultChecks(_dir: string, files: string[]): Array<[string, string[]]> {
  const ts = files.filter((f) => /^src\/.*\.ts$/.test(f));
  const code = files.filter((f) => /\.(ts|js|mjs)$/.test(f));
  const out: Array<[string, string[]]> = [['npx', ['tsc', '--noEmit']]];
  if (ts.length) out.push(['npx', ['eslint', '-c', 'config/eslint.config.js', ...ts]]);
  if (files.some((f) => f.startsWith('src/web/public/'))) out.push(['node', ['scripts/check-frontend-syntax.mjs']]);
  if (code.length)
    out.push([
      'npx',
      ['vitest', 'related', '--run', '--passWithNoTests', '--config', 'config/vitest.ci.config.ts', ...code],
    ]);
  return out;
}

export function supportPrompt(request: string, dir: string, branch: string): string {
  return [
    `You are Conclave's support engineer. The user asked:`,
    '',
    request,
    '',
    `You are in a git worktree of Conclave's own source code at ${dir} (branch ${branch}).`,
    'Read CLAUDE.md and CONCLAVE.md first; their rules apply.',
    'Make the smallest change that does what the user asked. Add or update a test when you change logic.',
    'Do NOT commit, push, start the server, or touch anything outside this folder: Conclave commits,',
    'checks and applies your change when the user clicks Apply.',
    'When you are done, say in two or three lines what you changed and how the user will see it, then stop.',
  ].join('\n');
}

export function createSupportService(deps: SupportDeps) {
  const now = deps.now ?? Date.now;
  const busy = new Set<string>();
  let applying = false;
  let chain: Promise<unknown> = Promise.resolve();

  /** Every ticket, oldest first. */
  async function readAll(): Promise<Ticket[]> {
    return listDocs<Ticket>('ticket').reverse();
  }
  const save = (t: Ticket) => putDoc('ticket', t.id, t, t.createdAt);
  /** One read-modify-write at a time. */
  function update(id: string, patch: Partial<Ticket>): Promise<Ticket> {
    const next = chain.then(async () => {
      const all = await readAll();
      const t = all.find((x) => x.id === id);
      if (!t) throw new AgentStoreError('No such support request', 'not_found');
      Object.assign(t, patch, { updatedAt: now() });
      save(t);
      return t;
    });
    chain = next.catch(() => {});
    return next;
  }
  async function get(id: string): Promise<Ticket> {
    if (!TICKET_ID.test(id)) throw new AgentStoreError('Invalid support request id', 'invalid');
    const t = (await readAll()).find((x) => x.id === id);
    if (!t) throw new AgentStoreError('No such support request', 'not_found');
    return t;
  }
  function claim(id: string) {
    if (busy.has(id)) throw new AgentStoreError('This request is busy, wait a moment', 'conflict');
    busy.add(id);
  }

  async function runChecks(t: Ticket): Promise<{ ok: boolean; log: string }> {
    const dir = worktreeDir(t.id);
    const list = (deps.checks ?? defaultChecks)(dir, t.files ?? []);
    let log = '';
    for (const [cmd, args] of list) {
      log += `$ ${cmd} ${args.join(' ')}\n`;
      try {
        const { stdout, stderr } = await run(cmd, args, {
          cwd: dir,
          timeout: CHECK_TIMEOUT_MS,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
        });
        log += tail(`${stdout}${stderr}`) + '\n';
      } catch (err) {
        return { ok: false, log: tail(log + errText(err)) };
      }
    }
    return { ok: true, log: tail(log + 'All checks passed.') };
  }

  /** Commit the worktree as one commit on top of `base`; returns the changed files (empty = nothing). */
  async function squash(t: Ticket): Promise<{ commit: string; files: string[] } | null> {
    const dir = worktreeDir(t.id);
    // Never name node_modules in the `add`: git refuses a pathspec that names an ignored path. Its link is a
    // symlink, which a `node_modules/` ignore pattern does not match, so drop it from the index instead.
    await git(dir, ['add', '-A']);
    await git(dir, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', 'node_modules']);
    // The agent was told not to commit; if it did anyway, fold that in too.
    await git(dir, ['reset', '--soft', t.base]);
    const files = (await git(dir, ['diff', '--cached', '--name-only', t.base])).split('\n').filter(Boolean);
    if (files.length === 0) return null;
    await git(dir, [
      '-c',
      'user.name=Conclave Support',
      '-c',
      'user.email=support@conclave.invalid',
      'commit',
      '--no-verify',
      '-q',
      '-m',
      `support: ${t.request.split('\n')[0].slice(0, 60)}\n\n${t.request.slice(0, 2000)}\n\nSupport-Request: ${t.id}`,
    ]);
    return { commit: await git(dir, ['rev-parse', 'HEAD']), files };
  }

  async function cleanup(t: Ticket, deleteBranch: 'merged' | 'unmerged') {
    if (t.sessionId) await deps.stopSession(t.sessionId).catch(() => {});
    await git(deps.repo, ['worktree', 'remove', '--force', worktreeDir(t.id)]).catch(() => {});
    await git(deps.repo, ['branch', deleteBranch === 'merged' ? '-d' : '-D', t.branch]).catch(() => {});
  }

  /** Build if the server runs from dist/, then restart unless only browser files changed. */
  async function goLive(t: Ticket, commit: string, files: string[]) {
    if (deps.build) await deps.build();
    if (goesLive(files) === 'reload') return update(t.id, { state: 'applied' });
    await update(t.id, { state: 'restarting' });
    await deps.restart(t.id, commit);
    return get(t.id);
  }

  return {
    list: async () => (await readAll()).sort((a, b) => b.createdAt - a.createdAt),
    get,

    async create(request: string, opts?: SupportCreateOptions): Promise<Ticket> {
      const text = request.trim();
      if (!text) throw new AgentStoreError('Say what you need', 'invalid');
      if (text.length > 8000) throw new AgentStoreError('Request too long (8000 characters max)', 'invalid');
      const liveBranch = await git(deps.repo, ['symbolic-ref', '--short', 'HEAD']).catch(() => '');
      if (!liveBranch) throw new AgentStoreError('The Conclave checkout is not on a branch', 'refused');
      const base = await git(deps.repo, ['rev-parse', 'HEAD']);
      const id = `sp-${now().toString(36)}`;
      const mode = opts?.mode?.trim() || 'claude';
      const agentName = opts?.agentName?.trim() || undefined;
      const t: Ticket = {
        id,
        request: text,
        state: 'working',
        branch: `support/${id}`,
        mode,
        ...(agentName ? { agentName } : {}),
        liveBranch,
        base,
        createdAt: now(),
        updatedAt: now(),
      };
      const dir = worktreeDir(id);
      await fs.mkdir(dirname(dir), { recursive: true, mode: 0o700 });
      await git(deps.repo, ['worktree', 'add', '-q', '-b', t.branch, dir, base]);
      // Checks need the dependencies; node_modules is ignored by git, so a link is invisible to commits.
      await fs.symlink(join(deps.repo, 'node_modules'), join(dir, 'node_modules'), 'dir').catch(() => {});
      await chain.then(async () => save(t));
      try {
        t.sessionId = await deps.startSession(
          dir,
          supportPrompt(text, dir, t.branch),
          `Support · ${text.slice(0, 40)}`,
          { mode, model: opts?.model, agentName }
        );
        return await update(id, { sessionId: t.sessionId });
      } catch (err) {
        return update(id, { state: 'failed', log: `Could not start the support agent: ${errText(err)}` });
      }
    },

    /** More instructions for the agent; a finished request goes back to work. */
    async message(id: string, text: string): Promise<Ticket> {
      const t = await get(id);
      if (!['working', 'ready', 'failed'].includes(t.state) || !t.sessionId)
        throw new AgentStoreError('This request is closed', 'conflict');
      if (!text.trim()) throw new AgentStoreError('Empty message', 'invalid');
      await deps.send(t.sessionId, text.trim().slice(0, 8000));
      return t.state === 'working' ? t : update(id, { state: 'working' });
    },

    /** Commit and run the checks (in the background; poll the ticket). */
    async check(id: string): Promise<Ticket> {
      claim(id);
      try {
        const t = await get(id);
        if (!['working', 'ready', 'failed'].includes(t.state))
          throw new AgentStoreError('Nothing to check', 'conflict');
        const squashed = await squash(t);
        if (!squashed) {
          busy.delete(id);
          return update(id, { state: 'working', log: 'No changes yet. Ask Support to make the change first.' });
        }
        const next = await update(id, { state: 'checking', commit: squashed.commit, files: squashed.files, log: '' });
        void runChecks(next)
          .then((r) =>
            update(id, {
              state: r.ok ? 'ready' : 'failed',
              log: r.log,
              goesLive: r.ok ? goesLive(next.files!) : undefined,
            })
          )
          .catch((err) => update(id, { state: 'failed', log: errText(err) }))
          .finally(() => busy.delete(id));
        return next;
      } catch (err) {
        busy.delete(id);
        throw err;
      }
    },

    async diff(id: string): Promise<string> {
      const t = await get(id);
      if (!t.commit) return '';
      const cwd = existsSync(worktreeDir(id)) ? worktreeDir(id) : deps.repo;
      return git(cwd, ['show', '--stat', '--patch', '--format=%s%n', t.commit]).catch(() => '');
    },

    async apply(id: string): Promise<Ticket> {
      if (applying) throw new AgentStoreError('Another change is being applied', 'conflict');
      claim(id);
      applying = true;
      try {
        let t = await get(id);
        if (t.state !== 'ready' || !t.commit) throw new AgentStoreError('Run the checks first', 'conflict');
        const branch = await git(deps.repo, ['symbolic-ref', '--short', 'HEAD']).catch(() => '');
        if (branch !== t.liveBranch)
          throw new AgentStoreError(
            `Conclave's checkout is on "${branch || 'no branch'}", not "${t.liveBranch}"; switch back first`,
            'conflict'
          );
        t = await update(id, { state: 'applying' });
        const head = await git(deps.repo, ['rev-parse', 'HEAD']);
        if (head !== t.base) {
          // Newer commits landed since the request started: replay on top, and check again.
          try {
            await git(worktreeDir(id), ['rebase', '-q', head]);
          } catch (err) {
            await git(worktreeDir(id), ['rebase', '--abort']).catch(() => {});
            return update(id, {
              state: 'failed',
              log: `Conflicts with newer changes to Conclave; ask Support to redo it.\n${errText(err)}`,
            });
          }
          const commit = await git(worktreeDir(id), ['rev-parse', 'HEAD']);
          t = await update(id, { base: head, commit });
          const r = await runChecks(t);
          if (!r.ok) return update(id, { state: 'failed', log: r.log });
        }
        try {
          await git(deps.repo, ['merge', '--ff-only', '-q', t.branch]);
        } catch (err) {
          return update(id, {
            state: 'ready',
            log: `Could not merge into the live checkout (a local edit there is in the way?).\n${errText(err)}`,
          });
        }
        await cleanup(t, 'merged');
        return await goLive(t, t.commit!, t.files ?? []);
      } catch (err) {
        if (err instanceof AgentStoreError) throw err;
        return update(id, { state: 'failed', log: `Apply failed: ${errText(err)}` });
      } finally {
        busy.delete(id);
        applying = false;
      }
    },

    async undo(id: string): Promise<Ticket> {
      if (applying) throw new AgentStoreError('Another change is being applied', 'conflict');
      claim(id);
      applying = true;
      try {
        const t = await get(id);
        if (t.state !== 'applied' || !t.commit)
          throw new AgentStoreError('Only an applied change can be undone', 'conflict');
        await git(deps.repo, [
          '-c',
          'user.name=Conclave Support',
          '-c',
          'user.email=support@conclave.invalid',
          'revert',
          '--no-edit',
          t.commit,
        ]);
        const revert = await git(deps.repo, ['rev-parse', 'HEAD']);
        await update(id, { state: 'undone', revert });
        if (deps.build) await deps.build();
        if (goesLive(t.files ?? []) === 'restart') await deps.restart(t.id, revert);
        return get(id);
      } catch (err) {
        if (err instanceof AgentStoreError) throw err;
        throw new AgentStoreError(`Undo failed: ${errText(err)}`, 'refused');
      } finally {
        busy.delete(id);
        applying = false;
      }
    },

    async discard(id: string): Promise<Ticket> {
      claim(id);
      try {
        const t = await get(id);
        if (!['working', 'ready', 'failed'].includes(t.state)) throw new AgentStoreError('Already closed', 'conflict');
        await cleanup(t, 'unmerged');
        return update(id, { state: 'discarded' });
      } finally {
        busy.delete(id);
      }
    },

    /** At boot: a restart finished (or was rolled back); the helper left its result next to the tickets. */
    async recover(): Promise<void> {
      const dir = dataPath('support');
      const names = await fs.readdir(dir).catch(() => [] as string[]);
      for (const n of names.filter((x) => /^result-sp-[a-z0-9]+\.json$/.test(x))) {
        const r = (await readJsonFile(join(dir, n)).catch(() => undefined)) as
          | { id?: string; ok?: boolean; revert?: string; reason?: string }
          | undefined;
        await fs.rm(join(dir, n), { force: true });
        if (!r?.id) continue;
        const t = await get(r.id).catch(() => null);
        if (t?.state !== 'restarting') continue; // an Undo's restart needs no update
        await update(r.id, r.ok ? { state: 'applied' } : { state: 'rolled-back', revert: r.revert, log: r.reason });
      }
      // A server that died in the middle of a check or an apply: say so instead of spinning forever.
      for (const t of await readAll()) {
        if (t.state === 'checking')
          await update(t.id, { state: 'failed', log: 'Conclave restarted during the checks; run them again.' });
        if (t.state === 'applying')
          await update(t.id, {
            state: 'failed',
            log: 'Conclave restarted while applying; check the log and try again.',
          });
      }
    },
  };
}

export type SupportService = ReturnType<typeof createSupportService>;

/**
 * Hand over to the restart helper: it waits for this process to exit, starts the server again (or
 * leaves that to systemd), and reverts `commit` when the new server does not answer in 60 s.
 */
export async function spawnRestartHelper(opts: {
  repo: string;
  ticketId: string;
  commit: string;
  statusUrl: string;
  build: boolean;
}): Promise<void> {
  const underSystemd = !!process.env.INVOCATION_ID;
  const cfg = {
    parentPid: process.pid,
    repo: opts.repo,
    ticketId: opts.ticketId,
    commit: opts.commit,
    statusUrl: opts.statusUrl,
    build: opts.build,
    relaunch: underSystemd
      ? null
      : { cmd: process.execPath, args: [...process.execArgv, ...process.argv.slice(1)], cwd: process.cwd() },
    resultFile: dataPath('support', `result-${opts.ticketId}.json`),
    logFile: dataPath('support', 'restart.log'),
  };
  const cfgPath = dataPath('support', `restart-${opts.ticketId}.json`);
  await writeFileAtomic(cfgPath, JSON.stringify(cfg));
  const out = await fs.open(cfg.logFile, 'a', 0o600);
  const child = spawn(process.execPath, [resolve(opts.repo, 'scripts/support-restart.mjs'), cfgPath], {
    detached: true,
    stdio: ['ignore', out.fd, out.fd],
    env: process.env,
  });
  child.unref();
  await out.close();
}
