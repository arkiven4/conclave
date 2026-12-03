/**
 * @fileoverview Conclave free mode (BRAINSTORM V) + free cloud tiers: a workspace switch under which
 * every agent but the lead runs only on options that cost nothing, so the human pays for one
 * subscription (the lead's).
 *
 * An entry of an agent's CLI chain is free when:
 * - it is a free cloud tier from `FREE_CLOUD_PROVIDERS` (OpenRouter `:free` / `openrouter/free`,
 *   Groq, Google Gemini, NVIDIA Build, or OpenCode Zen `-free`);
 * - it is an endpoint on this machine (loopback host, or the local model install `local-ollama`);
 * - the human listed its CLI or endpoint id in the workspace's `freeSources` (e.g. a CLI on a free plan).
 * Any other endpoint may be a paid API, so it is never assumed free.
 */
import type { AgentProfile } from './agent-store.js';
import { chainOf } from './auto-router.js';
import type { CliChoice } from './delegation.js';
import { FREE_CLOUD_PROVIDERS, findFreeProviderByUrl, hostOfUrl } from './free-providers.js';
import type { Workspace } from './workspace-store.js';

export interface FreeEndpoint {
  id: string;
  baseUrl: string;
  freeModelsOnly?: boolean;
  defaultModelId?: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** OpenCode Zen names its free models `…-free`: a pricing fact about that service, not CLI behaviour. */
const isOpenCodeFreeModel = (c: CliChoice) => c.cli === 'opencode' && /-free$/.test(c.model ?? '');

/** A model server on this machine: the local model install, or a loopback endpoint. */
export function isLocalEndpoint(id: string, endpoints: FreeEndpoint[]): boolean {
  if (id === 'local-ollama') return true;
  return LOCAL_HOSTS.has(hostOfUrl(endpoints.find((e) => e.id === id)?.baseUrl ?? '') ?? '');
}

/** True when `c` uses one of Conclave's free cloud tiers (not local, not a paid subscription). */
export function isFreeCloudChoice(c: CliChoice, endpoints: FreeEndpoint[]): boolean {
  if (!c.endpoint) return isOpenCodeFreeModel(c);
  if (isLocalEndpoint(c.endpoint, endpoints)) return false;
  const ep = endpoints.find((e) => e.id === c.endpoint);
  const provider = ep
    ? findFreeProviderByUrl(ep.baseUrl)
    : FREE_CLOUD_PROVIDERS.find((p) => p.needsKey && p.id === c.endpoint);
  if (provider) {
    const model = c.model ?? ep?.defaultModelId ?? '';
    if (provider.freeModelRule === 'openrouter') {
      return model ? provider.isFreeModel(model) : !!ep?.freeModelsOnly;
    }
    return !model || provider.isFreeModel(model);
  }
  return !!ep?.freeModelsOnly;
}

export function isFreeChoice(c: CliChoice, endpoints: FreeEndpoint[], declared: readonly string[]): boolean {
  if (declared.includes(c.endpoint ?? c.cli)) return true;
  if (c.endpoint && isLocalEndpoint(c.endpoint, endpoints)) return true;
  return isFreeCloudChoice(c, endpoints);
}

/**
 * Pooled free cloud models (OpenRouter `:free`, Groq, Gemini, NVIDIA, OpenCode `-free`): rate-limited
 * per provider/model, so the auto-router rotates them (auto-router.ts `rotatePool`). Local and declared
 * sources are not pooled.
 */
export function isPooledFree(c: CliChoice, endpoints: FreeEndpoint[]): boolean {
  return isFreeCloudChoice(c, endpoints);
}

/** True when all configured CLI choices of `agent` are free cloud tiers (worker-only rule). */
export function isFreeTierAgent(
  agent: Pick<AgentProfile, 'preferredCli' | 'preferredModel' | 'cliChain'>,
  endpoints: FreeEndpoint[]
): boolean {
  const chain = chainOf(agent as AgentProfile);
  return chain.length > 0 && chain.every((c) => isFreeCloudChoice(c, endpoints));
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
