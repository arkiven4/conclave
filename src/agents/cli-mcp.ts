/**
 * @fileoverview AgentMeet MCP registration for CLIs that read MCP servers only from their user-level
 * config (`capabilities.agentMcpRegister`, agy today). Opt-in by the user (owner decision 2026-11-29):
 * the CLI's own `mcp add` writes ONE `agentmeet` entry; the config file is copied to
 * `<file>.agentmeet-bak` first, and `off` runs the CLI's `mcp remove`. Outside a Codeman pane the server
 * finds no CODEMAN_API_URL and only reports that it is not configured.
 */
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getCli } from '../config/cli-registry/index.js';
import { AgentStoreError } from './agent-store.js';
import { binaryFor, runHeadless } from './review.js';
import { agentMcpServer } from './snapshot.js';
import { AGENT_TOOL_NAMES } from '../mcp-server.js';
import { writeFileAtomic } from './agent-store.js';

export const AGENT_MCP_NAME = 'agentmeet';

function expand(argv: string[]): string[] {
  const s = agentMcpServer();
  return argv.flatMap((a) =>
    a === '{serverArgv}' ? [s.command, ...s.args] : a === '{server}' ? [AGENT_MCP_NAME] : [a]
  );
}

function setup(mode: string) {
  const caps = getCli(mode)?.capabilities;
  const reg = caps?.agentMcpRegister;
  if (!reg) throw new AgentStoreError(`"${mode}" takes MCP servers per launch; nothing to register`, 'invalid');
  const bin = binaryFor(mode);
  if (!bin) throw new AgentStoreError(`"${mode}" is not installed`, 'not_found');
  return { reg, bin, file: caps.mcpConfig ? join(homedir(), caps.mcpConfig.path) : undefined };
}

/** Whether the CLI's config already lists the agentmeet server (unreadable = false). */
export async function cliMcpRegistered(mode: string): Promise<boolean> {
  const file = getCli(mode)?.capabilities.mcpConfig?.path;
  if (!file) return false;
  try {
    const j = JSON.parse(await fs.readFile(join(homedir(), file), 'utf-8')) as { mcpServers?: Record<string, unknown> };
    return !!j.mcpServers && Object.hasOwn(j.mcpServers, AGENT_MCP_NAME);
  } catch {
    return false;
  }
}

/** `settings` with the agentmeet tools added to (on) or removed from (off) `permissions.allow`; other entries kept. */
export function withAgentAllow(settings: Record<string, unknown>, entry: string, on: boolean): Record<string, unknown> {
  const ours = AGENT_TOOL_NAMES.map((t) => entry.replaceAll('{server}', AGENT_MCP_NAME).replaceAll('{tool}', t));
  const perms = (
    settings.permissions && typeof settings.permissions === 'object' ? settings.permissions : {}
  ) as Record<string, unknown>;
  const kept = (Array.isArray(perms.allow) ? perms.allow : []).filter((e) => !ours.includes(e as string));
  return { ...settings, permissions: { ...perms, allow: on ? [...kept, ...ours] : kept } };
}

async function applyAllow(mode: string, on: boolean): Promise<void> {
  const allow = getCli(mode)?.capabilities.agentMcpRegister?.allow;
  if (!allow) return;
  const file = join(homedir(), allow.path);
  let text: string | undefined;
  try {
    text = await fs.readFile(file, 'utf-8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  if (text === undefined && !on) return;
  let settings: Record<string, unknown> = {};
  if (text !== undefined) {
    try {
      settings = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Never overwrite a file we could not read: the user's own settings would be lost.
      throw new AgentStoreError(`${allow.path} is not valid JSON; tool approvals not changed`, 'refused');
    }
    await fs.copyFile(file, `${file}.agentmeet-bak`);
  }
  await fs.mkdir(join(file, '..'), { recursive: true });
  await writeFileAtomic(file, JSON.stringify(withAgentAllow(settings, allow.entry, on), null, 2));
}

/**
 * Boot-time refresh: a registered CLI whose allow list lacks a newer agent tool (one added after the
 * user registered) gets the missing entries, or that tool stalls on an approval dialog nobody answers.
 * Touches only CLIs the user already registered, and only when an entry is missing.
 */
export async function refreshCliMcpAllow(modes: string[]): Promise<string[]> {
  const fixed: string[] = [];
  for (const mode of modes) {
    const allow = getCli(mode)?.capabilities.agentMcpRegister?.allow;
    if (!allow || !(await cliMcpRegistered(mode))) continue;
    let current: unknown[] = [];
    try {
      const j = JSON.parse(await fs.readFile(join(homedir(), allow.path), 'utf-8')) as {
        permissions?: { allow?: unknown[] };
      };
      current = Array.isArray(j.permissions?.allow) ? j.permissions.allow : [];
    } catch {
      /* missing or unreadable: applyAllow creates it, or refuses an unreadable file */
    }
    const ours = withAgentAllow({}, allow.entry, true) as { permissions: { allow: string[] } };
    if (ours.permissions.allow.every((e) => current.includes(e))) continue;
    await applyAllow(mode, true);
    fixed.push(mode);
  }
  return fixed;
}

export async function setCliMcp(mode: string, on: boolean): Promise<{ registered: boolean; backup?: string }> {
  const { reg, bin, file } = setup(mode);
  let backup: string | undefined;
  if (on && file) {
    backup = `${file}.agentmeet-bak`;
    await fs.copyFile(file, backup).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e; // no config yet: nothing to keep
      backup = undefined;
    });
  }
  const r = await runHeadless(bin, expand(on ? reg.add : reg.remove), {
    cwd: homedir(),
    env: { ...process.env },
    timeoutMs: 30_000,
  });
  if (r.code !== 0 && on) throw new AgentStoreError(`${mode} mcp add failed (exit ${r.code})`, 'refused');
  await applyAllow(mode, on);
  return { registered: await cliMcpRegistered(mode), ...(backup ? { backup } : {}) };
}
