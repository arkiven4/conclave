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
  return { registered: await cliMcpRegistered(mode), ...(backup ? { backup } : {}) };
}
