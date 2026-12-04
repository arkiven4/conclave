/**
 * @fileoverview Deterministic verification gate for delegated tasks.
 * Runs the workspace's `verify: <cmd>` recipe from project memory before a worker's
 * `done` result is accepted, feeding exact compiler/test failures back on retry so
 * budget/cheap models can fix errors deterministically.
 */
import { spawn } from 'node:child_process';
import { readMemory } from './memory-store.js';
import type { Task } from './task-store.js';
import { resolveCasePath } from '../web/routes/case-routes.js';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 3_500;

export interface VerifyRunResult {
  ok: boolean;
  command: string;
  exitCode: number;
  outputTail: string;
  durationMs: number;
}

/** Reads `verify: <command>` from the case's project memory, if configured. */
export async function resolveVerifyRecipe(caseName?: string): Promise<string | undefined> {
  if (!caseName) return undefined;
  const mem = await readMemory('project', undefined, caseName).catch(() => undefined);
  for (const e of mem?.entries ?? []) {
    const m = /^verify:\s*(.+)$/im.exec(e.text);
    if (m) return m[1].trim().slice(0, 300);
  }
  return undefined;
}

/** Runs a shell verification command in `cwd` with a bounded timeout and truncated tail output. */
export function runVerifyCommand(
  command: string,
  cwd: string,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<VerifyRunResult> {
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn('sh', ['-lc', command], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1' },
    });

    let buf = '';
    let timedOut = false;
    const append = (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      if (buf.length > MAX_OUTPUT_CHARS * 2) {
        buf = buf.slice(-MAX_OUTPUT_CHARS * 2);
      }
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        command,
        exitCode: 1,
        outputTail: err.message.slice(-MAX_OUTPUT_CHARS),
        durationMs: Date.now() - start,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const exitCode = timedOut ? 124 : (code ?? 1);
      const tail = (timedOut ? `${buf}\n[verify-gate] timed out after ${timeoutMs}ms` : buf)
        .trim()
        .slice(-MAX_OUTPUT_CHARS);
      resolve({
        ok: !timedOut && exitCode === 0,
        command,
        exitCode,
        outputTail: tail,
        durationMs: Date.now() - start,
      });
    });
  });
}

/** Runs the project's `verify:` recipe for a task when both recipe and working directory exist. */
export async function verifyTaskResult(task: Task): Promise<VerifyRunResult | null> {
  const command = await resolveVerifyRecipe(task.caseName);
  if (!command) return null;
  let cwd = task.worktreePath;
  if (!cwd && task.caseName) {
    cwd = await resolveCasePath(task.caseName).catch(() => undefined);
  }
  if (!cwd) return null;
  return runVerifyCommand(command, cwd);
}
