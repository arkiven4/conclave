/**
 * @fileoverview Single provider table for Conclave's free cloud tiers (OpenRouter, Groq, Google Gemini,
 * NVIDIA Build, and OpenCode Zen). One source of truth for id, label, base URL, key prefix hint,
 * free-model predicate, training policy, and rate-limit notes.
 *
 * Security rule: never include an endpoint that publishes prompts publicly. Free tiers whose prompts
 * may be used for training by the provider are marked `mayTrain: true` so Settings, the wizard, and
 * workspace guards surface it clearly and keep sensitive / "No free cloud tiers here" workspaces off
 * every free cloud tier.
 */
import { posix } from 'node:path';
import { isSensitivePath } from '../web/sensitive-path.js';
import { redactSecrets } from './text-safety.js';

export type FreeModelRule = 'openrouter' | 'all' | 'suffix-free';

export interface FreeCloudProvider {
  id: string;
  label: string;
  /** OpenAI-compatible base URL; omitted when the CLI handles it natively (OpenCode Zen). */
  baseUrl?: string;
  /** Hostname(s) used to recognize saved endpoints in `custom-model-hosts.json`. */
  hosts: readonly string[];
  keyPrefixHint?: string;
  keyLabel?: string;
  needsKey: boolean;
  /** True when prompts sent to this free tier may be used by the provider for training. */
  mayTrain: boolean;
  /** True when discovery keeps only models matching `isFreeModel`. */
  freeModelsOnly: boolean;
  freeModelRule: FreeModelRule;
  isFreeModel: (modelId: string) => boolean;
  tierBadge: string;
  rateLimitNote?: string;
  intro: string;
}

export const isOpenRouterFreeModelId = (id: string): boolean => id.endsWith(':free') || id === 'openrouter/free';

export const FREE_CLOUD_PROVIDERS: readonly FreeCloudProvider[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter (free models)',
    baseUrl: 'https://openrouter.ai/api',
    hosts: ['openrouter.ai'],
    keyPrefixHint: 'sk-or-…',
    keyLabel: 'OpenRouter API key',
    needsKey: true,
    mayTrain: true,
    freeModelsOnly: true,
    freeModelRule: 'openrouter',
    isFreeModel: isOpenRouterFreeModelId,
    tierBadge: 'free tier, prompts may be used for training',
    intro: 'The key is sent only to openrouter.ai. Only free models are used.',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    hosts: ['api.groq.com'],
    keyPrefixHint: 'gsk_…',
    keyLabel: 'Groq API key',
    needsKey: true,
    mayTrain: false,
    freeModelsOnly: true,
    freeModelRule: 'all',
    isFreeModel: (id) => id.length > 0,
    tierBadge: 'free tier',
    rateLimitNote: '8,000 tokens/minute limit; Conclave rotates away on 429.',
    intro:
      'The key is sent only to api.groq.com. Does not train (ZDR on). 8,000 tokens/minute limit; Conclave rotates away on 429.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    hosts: ['generativelanguage.googleapis.com'],
    keyPrefixHint: 'AIza…',
    keyLabel: 'Google AI Studio API key',
    needsKey: true,
    mayTrain: true,
    freeModelsOnly: true,
    freeModelRule: 'all',
    isFreeModel: (id) => id.length > 0,
    tierBadge: 'free tier, prompts may be used for training',
    intro:
      'The key is sent only to generativelanguage.googleapis.com. Free tier prompts may be used by Google for training.',
  },
  {
    id: 'nvidia',
    label: 'NVIDIA Build',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    hosts: ['integrate.api.nvidia.com'],
    keyPrefixHint: 'nvapi-…',
    keyLabel: 'NVIDIA Build API key',
    needsKey: true,
    mayTrain: true,
    freeModelsOnly: true,
    freeModelRule: 'all',
    isFreeModel: (id) => id.length > 0,
    tierBadge: 'free tier, prompts may be used for training',
    intro: 'The key is sent only to integrate.api.nvidia.com (build.nvidia.com trial). Prompts may be used by NVIDIA.',
  },
  {
    id: 'opencode-zen',
    label: 'OpenCode Zen (free models)',
    hosts: [],
    needsKey: false,
    mayTrain: true,
    freeModelsOnly: true,
    freeModelRule: 'suffix-free',
    isFreeModel: (id) => /-free$/.test(id),
    tierBadge: 'free tier, prompts may be used for training',
    intro:
      'No key needed: its free models (ids ending -free) run through the opencode CLI itself. Free models may be used for training.',
  },
];

export function hostOfUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function findFreeProviderByUrl(baseUrl: string): FreeCloudProvider | undefined {
  const host = hostOfUrl(baseUrl);
  if (!host) return undefined;
  return FREE_CLOUD_PROVIDERS.find((p) => p.hosts.includes(host));
}

export function findFreeProviderForHost(host: { id?: string; baseUrl?: string }): FreeCloudProvider | undefined {
  if (host.baseUrl) {
    const byUrl = findFreeProviderByUrl(host.baseUrl);
    if (byUrl) return byUrl;
  }
  return host.id ? FREE_CLOUD_PROVIDERS.find((p) => p.needsKey && p.id === host.id) : undefined;
}

/** Public-safe provider metadata served to the web UI and Android app. */
export function publicFreeProviderInfo() {
  return FREE_CLOUD_PROVIDERS.map(({ isFreeModel: _fn, ...rest }) => rest);
}

const SENSITIVE_BASENAME_RE =
  /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials(?:\.[^/]+)?|\.(?:npmrc|pypirc|netrc|git-credentials|pgpass))$/i;

/** True when `nameOrPath` names a dotenv, key, or credential file that must never be sent to a free tier. */
export function isSensitiveFreeTierFile(nameOrPath: string): boolean {
  const norm = nameOrPath.trim().replace(/\\/g, '/');
  if (!norm) return false;
  const base = posix.basename(norm);
  if (SENSITIVE_BASENAME_RE.test(base)) return true;
  if (isSensitivePath(norm)) return true;
  if (!norm.startsWith('/') && isSensitivePath(`/${norm.replace(/^\.\//, '')}`)) return true;
  return false;
}

/** Scrubs secrets from text before it leaves for a free cloud tier. */
export function sanitizeTextForFreeTier(text: string): string {
  return redactSecrets(text);
}
