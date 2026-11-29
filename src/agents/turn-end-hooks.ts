/**
 * @fileoverview AgentMeet turn-end hooks written into an agent session's workspace, for CLIs that read
 * hooks only from files (`capabilities.agentStopHook`: 'agy-hooks-json', 'opencode-plugin'). Owner decision
 * 2026-11-29: project files, never the user's global config. Both are ADD-ONLY: a file that does not parse,
 * a symlink on the way, or a file Codeman did not write is left alone (that session simply keeps the
 * screen-based idle). Outside a Codeman pane the hook finds no CODEMAN_API_URL and does nothing.
 */
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { getCli } from '../config/cli-registry/index.js';
import { agentStopHookCommand } from '../hooks-config.js';
import { writeFileAtomic } from './agent-store.js';

export const AGY_HOOK_NAME = 'agentmeet-turn-end';
export const OPENCODE_PLUGIN_FILE = 'agentmeet-turn-end.js';
const PLUGIN_MARKER = '// agentmeet-turn-end (written by Codeman AgentMeet; safe to delete)';

/** lstat every component below `root`: false when any existing one is not a plain directory. */
async function plainDirs(root: string, parts: string[]): Promise<boolean> {
  for (let i = 1; i <= parts.length; i++) {
    const st = await fs.lstat(join(root, ...parts.slice(0, i))).catch(() => undefined);
    if (!st) return true; // the rest does not exist yet: mkdir makes plain folders
    if (!st.isDirectory()) return false;
  }
  return true;
}

export function opencodePluginSource(): string {
  return `${PLUGIN_MARKER}
import { spawn } from "node:child_process";
const CMD = ${JSON.stringify(agentStopHookCommand())};
export const AgentMeetTurnEnd = async () => ({
  event: async ({ event }) => {
    if (event.type !== "session.idle" || !process.env.CODEMAN_SESSION_ID) return;
    const p = spawn("sh", ["-c", CMD], { stdio: ["pipe", "ignore", "ignore"] });
    p.stdin.end("{}");
  },
});
`;
}

async function ensureAgyHook(workingDir: string): Promise<boolean> {
  if (!(await plainDirs(workingDir, ['.agents']))) return false;
  const file = join(workingDir, '.agents', 'hooks.json');
  const st = await fs.lstat(file).catch(() => undefined);
  if (st && !st.isFile()) return false;
  let doc: Record<string, unknown> = {};
  if (st) {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf-8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      doc = parsed as Record<string, unknown>;
    } catch {
      return false; // never rewrite a file we cannot read back
    }
    if (Object.hasOwn(doc, AGY_HOOK_NAME)) return true;
  }
  doc[AGY_HOOK_NAME] = { Stop: [{ type: 'command', command: agentStopHookCommand(), timeout: 30 }] };
  await fs.mkdir(join(workingDir, '.agents'), { recursive: true });
  await writeFileAtomic(file, JSON.stringify(doc, null, 2) + '\n');
  return true;
}

/** cursor-agent: `.cursor/hooks.json` `{ version: 1, hooks: { stop: [{ command }] } }`; ours is found by its command. */
async function ensureCursorHook(workingDir: string): Promise<boolean> {
  if (!(await plainDirs(workingDir, ['.cursor']))) return false;
  const file = join(workingDir, '.cursor', 'hooks.json');
  const st = await fs.lstat(file).catch(() => undefined);
  if (st && !st.isFile()) return false;
  let doc: { version?: unknown; hooks?: Record<string, unknown> } = { version: 1 };
  if (st) {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf-8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      doc = parsed as typeof doc;
    } catch {
      return false;
    }
  }
  const hooks = doc.hooks ?? {};
  if (typeof hooks !== 'object' || Array.isArray(hooks)) return false;
  const stop = hooks.stop ?? [];
  if (!Array.isArray(stop)) return false;
  const command = agentStopHookCommand();
  if (stop.some((h) => (h as { command?: unknown })?.command === command)) return true;
  doc.hooks = { ...hooks, stop: [...stop, { command }] };
  await fs.mkdir(join(workingDir, '.cursor'), { recursive: true });
  await writeFileAtomic(file, JSON.stringify(doc, null, 2) + '\n');
  return true;
}

async function ensureOpencodePlugin(workingDir: string): Promise<boolean> {
  const parts = ['.opencode', 'plugin'];
  if (!(await plainDirs(workingDir, parts))) return false;
  const file = join(workingDir, ...parts, OPENCODE_PLUGIN_FILE);
  const st = await fs.lstat(file).catch(() => undefined);
  if (st) {
    if (!st.isFile()) return false;
    const text = await fs.readFile(file, 'utf-8').catch(() => '');
    if (!text.startsWith(PLUGIN_MARKER)) return false; // the user's own file of that name
    if (text === opencodePluginSource()) return true;
  }
  await fs.mkdir(join(workingDir, ...parts), { recursive: true });
  await writeFileAtomic(file, opencodePluginSource());
  return true;
}

/** Installs the CLI's file-based turn-end hook in `workingDir`. False = not installed (left as found). */
export async function ensureTurnEndHook(mode: string, workingDir: string): Promise<boolean> {
  const kind = getCli(mode)?.capabilities.agentStopHook;
  if (kind === 'agy-hooks-json') return ensureAgyHook(workingDir).catch(() => false);
  if (kind === 'opencode-plugin') return ensureOpencodePlugin(workingDir).catch(() => false);
  if (kind === 'cursor-hooks-json') return ensureCursorHook(workingDir).catch(() => false);
  return false;
}
