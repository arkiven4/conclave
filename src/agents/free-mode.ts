/**
 * @fileoverview Conclave free mode (BRAINSTORM V): a workspace switch under which every agent but the
 * lead runs only on options that cost nothing, so the human pays for one subscription (the lead's).
 *
 * An entry of an agent's CLI chain is free when:
 * - it is an OpenRouter endpoint with a free model (`…:free`, or the `openrouter/free` router);
 * - it is an endpoint on this machine (loopback host, or the local model install `local-ollama`);
 * - it is an OpenCode free model (an id ending `-free`, OpenCode Zen's naming);
 * - the human listed its CLI or endpoint id in the workspace's `freeSources` (e.g. a CLI on a free plan).
 * Any other endpoint may be a paid API, so it is never assumed free.
 */
import type { AgentProfile } from './agent-store.js';
import { chainOf } from './auto-router.js';
import type { CliChoice } from './delegation.js';
import type { Workspace } from './workspace-store.js';

export interface FreeEndpoint {
  id: string;
  baseUrl: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

/** OpenCode Zen names its free models `…-free`: a pricing fact about that service, not CLI behaviour. */
const isOpenCodeFreeModel = (c: CliChoice) => c.cli === 'opencode' && /-free$/.test(c.model ?? '');

/** A model server on this machine: the local model install, or a loopback endpoint. */
export function isLocalEndpoint(id: string, endpoints: FreeEndpoint[]): boolean {
  if (id === 'local-ollama') return true;
  return LOCAL_HOSTS.has(hostOf(endpoints.find((e) => e.id === id)?.baseUrl ?? '') ?? '');
}

export function isFreeChoice(c: CliChoice, endpoints: FreeEndpoint[], declared: readonly string[]): boolean {
  if (declared.includes(c.endpoint ?? c.cli)) return true;
  const model = c.model ?? '';
  if (!c.endpoint) return isOpenCodeFreeModel(c);
  if (isLocalEndpoint(c.endpoint, endpoints)) return true;
  const host = hostOf(endpoints.find((e) => e.id === c.endpoint)?.baseUrl ?? '');
  return host === 'openrouter.ai' && (model.endsWith(':free') || model === 'openrouter/free');
}

/**
 * Pooled free cloud models (OpenRouter `:free`, OpenCode `-free`): rate-limited per model by their host,
 * so the auto-router rotates them (auto-router.ts `rotatePool`). Local and declared sources are not pooled.
 */
export function isPooledFree(c: CliChoice, endpoints: FreeEndpoint[]): boolean {
  const model = c.model ?? '';
  if (!c.endpoint) return isOpenCodeFreeModel(c);
  const host = hostOf(endpoints.find((e) => e.id === c.endpoint)?.baseUrl ?? '');
  return host === 'openrouter.ai' && (model.endsWith(':free') || model === 'openrouter/free');
}

/** True when free mode limits this agent in this workspace (the lead is never limited). */
export const freeModeApplies = (ws: Workspace | undefined, agentId: string): ws is Workspace =>
  !!ws?.freeMode && ws.lead !== agentId;

/** The agent's chain cut to its free entries, in its own order. */
export function freeChain(agent: AgentProfile, ws: Workspace, endpoints: FreeEndpoint[]): CliChoice[] {
  return chainOf(agent).filter((c) => isFreeChoice(c, endpoints, ws.freeSources));
}

export const noFreeOptionMessage = (agentName: string) =>
  `Free mode: ${agentName} has no $0 option. Add a free model to its CLI list, or mark one of its CLIs as free in the workspace settings.`;
