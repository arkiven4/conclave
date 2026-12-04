/**
 * @fileoverview Conclave setup wizard (BRAINSTORM P): admin only, once. Coding agents → models →
 * computers → first agents → your profile → done. Every step can be skipped. Other users get only
 * the profile step (`ProfileStep` alone). All server text is rendered as text, never HTML.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { saveModelEndpoint } from './model-setup.js';
import { ActionStatus, actionRequest, usePageAction } from './page-controls.js';
import { characterAssetUrl } from './character/assets.js';

export const AVATAR_STYLES = ['notionists', 'lorelei', 'open-peeps', 'pixel-art', 'thumbs', 'voxel-bot'];
export const LANGUAGES = [
  ['en', 'English'],
  ['id', 'Bahasa Indonesia'],
  ['zh-CN', '中文 (简体)'],
  ['ja', '日本語'],
  ['es', 'Español'],
  ['de', 'Deutsch'],
  ['fr', 'Français'],
];

export function agentAvatar(a) {
  const [style, ...rest] = String(a.avatar || '').split(':');
  if (style === 'character' && /^[a-f0-9]{64}$/.test(rest[0]) && rest.length === 1) {
    return characterAssetUrl(a.id, 'still', rest[0]);
  }
  return AVATAR_STYLES.includes(style) && rest.length
    ? avatarUrl(style, rest.join(':'))
    : avatarUrl('notionists', a.name);
}

export function avatarUrl(style, seed) {
  return `api/conclave/avatar?style=${encodeURIComponent(style)}&seed=${encodeURIComponent(seed)}`;
}

/** Starter teams on the team step: role ids of the shipped packs (`roles/`). The lead leads the org. */
export const TEAM_PRESETS = [
  ['software', 'Software', ['lead', 'backend', 'frontend', 'reviewer']],
  ['research', 'Research', ['lead', 'research-methodologist', 'training-engineer', 'statistician', 'paper-writer']],
  ['game', 'Game', ['lead', 'game-director', 'gameplay-programmer', 'technical-artist', 'playtester']],
  [
    'game-studio',
    'Game Studio',
    ['game-director', 'game-producer', 'system-designer', 'gameplay-programmer', 'qa-lead'],
  ],
  ['general', 'General', ['lead', 'scout', 'report-writer', 'reviewer']],
];
const PRESET_NAMES = ['Mira', 'Arun', 'Lena', 'Theo', 'Nia'];
export const presetRows = (key) =>
  (TEAM_PRESETS.find((p) => p[0] === key) ?? TEAM_PRESETS[0])[2].map((position, i) => ({
    key: `${key}-${position}`,
    name: PRESET_NAMES[i],
    position,
    tier: 'subscription',
  }));

/** The role catalogue from the server: `{ groups, roles }`, empty until it answers. */
export function useRoles() {
  const [cat, setCat] = useState({ groups: [], roles: [] });
  useEffect(() => {
    api('api/roles').then((r) => r.ok && setCat(r.json.data));
  }, []);
  return cat;
}

/** `<option>`s of every role, grouped as in the catalogue. */
export function RoleOptions({ cat }) {
  const sections = cat.groups.flatMap((g) => {
    const inGroup = cat.roles.filter((r) => r.group === g);
    return [...new Set(inGroup.map((r) => r.subgroup))].map((sub) => [
      sub ? `${g}: ${sub}` : g,
      inGroup.filter((r) => r.subgroup === sub),
    ]);
  });
  return sections.map(
    ([label, roles]) =>
      html`<optgroup key=${label} label=${label}>
        ${roles.map((r) => html`<option key=${r.id} value=${r.id}>${r.label}</option>`)}
      </optgroup>`
  );
}

/** What an agent runs on: a paid plan's CLI, a free cloud model, or a model on this network. */
export const TIERS = [
  ['subscription', 'Subscription'],
  ['free', 'Free'],
  ['local', 'Local'],
];

/**
 * Single provider table for Conclave's free cloud tiers (mirrors src/agents/free-providers.ts).
 * Never include an endpoint that publishes prompts publicly.
 */
export const FREE_CLOUD_PROVIDERS = [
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
    tierBadge: 'free tier, prompts may be used for training',
    intro:
      'No key needed: its free models (ids ending -free) run through the opencode CLI itself. Free models may be used for training.',
  },
];

const LOCAL_HOST = /^(localhost|127\.|\[?::1\]?$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.|.*\.local$)/;

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function freeProviderForEndpoint(ep) {
  const host = hostOf(ep?.baseUrl);
  return (
    FREE_CLOUD_PROVIDERS.find((p) => p.hosts.includes(host)) ??
    FREE_CLOUD_PROVIDERS.find((p) => p.needsKey && p.id === ep?.id)
  );
}

export function isFreeCloudChoice(choice, endpoints = []) {
  if (!choice) return false;
  if (!choice.endpoint) return choice.cli === 'opencode' && /-free$/.test(choice.model || '');
  const ep = endpoints.find((e) => e.id === choice.endpoint);
  if (ep && (ep.id === 'local-ollama' || LOCAL_HOST.test(hostOf(ep.baseUrl)))) return false;
  const provider = freeProviderForEndpoint(ep ?? { id: choice.endpoint });
  if (!provider) return !!ep?.freeModelsOnly;
  const model = choice.model ?? ep?.defaultModelId ?? '';
  if (provider.freeModelRule === 'openrouter') {
    return model ? model.endsWith(':free') || model === 'openrouter/free' : !!ep?.freeModelsOnly;
  }
  return true;
}

export function isFreeTierAgent(agent, endpoints = []) {
  const chain = agent?.cliChain?.length
    ? agent.cliChain
    : agent?.preferredCli
      ? [{ cli: agent.preferredCli, model: agent.preferredModel }]
      : [];
  return chain.length > 0 && chain.every((c) => isFreeCloudChoice(c, endpoints));
}

/**
 * Pure: the options of each tier. Subscription = installed coding agents; Free = free cloud providers
 * + OpenCode Zen `-free` models; Local = models of an endpoint on this machine or network. Endpoint
 * models run through OpenCode, so Free and Local need it installed. Option value = a stable key,
 * `choice` = the agent's chain entry.
 */
export function tierOptions(clis, endpoints, zenModels = []) {
  const out = { subscription: [], free: [], local: [] };
  for (const c of clis) out.subscription.push({ value: `cli:${c.id}`, label: c.label, choice: { cli: c.id } });
  if (!clis.some((c) => c.id === 'opencode')) return out;
  for (const ep of endpoints) {
    const host = hostOf(ep.baseUrl);
    if (!host) continue;
    const provider = freeProviderForEndpoint(ep);
    const tier = provider ? 'free' : ep.id === 'local-ollama' || LOCAL_HOST.test(host) ? 'local' : null;
    if (!tier) continue;
    for (const model of ep.models ?? []) {
      if (provider?.freeModelRule === 'openrouter' && !(model.endsWith(':free') || model === 'openrouter/free'))
        continue;
      out[tier].push({
        value: `ep:${ep.id}:${model}`,
        label: `${model} · ${ep.label}`,
        choice: { cli: 'opencode', endpoint: ep.id, model },
      });
    }
  }
  for (const model of zenModels) {
    if (!/-free$/.test(model)) continue;
    out.free.push({
      value: `zen:${model}`,
      label: `${model} · OpenCode Zen`,
      choice: { cli: 'opencode', model },
    });
  }
  return out;
}

/** Org for the team step: the lead reports to the human, everyone else to the lead. */
export function teamOrg(org, ids) {
  const [lead, ...rest] = ids;
  const nodes = { ...(org.nodes || {}) };
  if (lead) nodes[lead] = { ...(nodes[lead] || {}), reportsTo: 'human', canDelegateTo: rest };
  for (const id of rest) nodes[id] = { ...(nodes[id] || {}), reportsTo: lead || 'human' };
  return { ...org, nodes };
}

/** A hub keeps workspaces, agents and chat; a member only runs agent work for a hub, so it skips those steps. */
export const STEPS = {
  hub: [
    ['role', 'This computer'],
    ['agents', 'AI Engines'],
    ['models', 'Models'],
    ['computers', 'Computers'],
    ['team', 'First agents'],
    ['profile', 'Your profile'],
  ],
  member: [
    ['role', 'This computer'],
    ['agents', 'AI Engines'],
    ['profile', 'Your profile'],
  ],
};
const STEP_KEY = 'conclave-setup-step';
const ROLE_KEY = 'conclave-setup-role';

function Msg({ err, ok }) {
  if (err) return html`<p class="error" role="alert">${err}</p>`;
  if (ok) return html`<p class="ok" role="status">${ok}</p>`;
  return null;
}

// ---------------------------------------------------------------- step 0: hub or member

function RoleStep({ role, setRole, member, onJoined }) {
  const [join, setJoin] = useState({ hubUrl: '', token: '' });
  const action = usePageAction();
  function joinHub(e) {
    e.preventDefault();
    action.run('Joining…', async () => {
      await actionRequest(
        'api/member',
        {
          method: 'PUT',
          body: { hubUrl: join.hubUrl.trim(), token: join.token.trim() },
        },
        'Check the hub address and member token, then try again.'
      );
      setJoin({ hubUrl: '', token: '' });
      await onJoined();
      return 'This computer is now a member. It connects to the hub in a moment.';
    });
  }
  if (member?.configured)
    return html`<${ActionStatus} action=${action} />
      <p class="lead">
        This computer is a <strong>member</strong> of the hub at <code>${member.hubUrl}</code>. Agents and chat live on
        the hub; this computer runs the work it is given.
      </p>`;
  const choice = (value, title, text) =>
    html`<label class=${'panel choice' + (role === value ? ' on' : '')}>
      <input type="radio" name="role" value=${value} checked=${role === value} onChange=${() => setRole(value)} />
      <span><strong>${title}</strong><br /><span class="hint">${text}</span></span>
    </label>`;
  return html`<p class="lead">Is this your main Conclave computer, or an extra one that works for it?</p>
    <fieldset class="bare stack">
      <legend class="sr-only">Role of this computer</legend>
      ${choice(
        'hub',
        'Main computer (hub)',
        'Keeps your workspaces, agents, memory and chat. Pick this if it is your first or only Conclave computer.'
      )}
      ${choice(
        'member',
        'Extra computer (joins a hub)',
        'Runs agent work for a hub you already set up, for example a machine with a big GPU. You need a member token from the hub (hub setup, step Computers).'
      )}
    </fieldset>
    ${role === 'member' &&
    html`<form class="panel" onSubmit=${joinHub}>
      <h3>Join the hub</h3>
      <div class="field">
        <label for="jh-url">Hub address</label>
        <input
          id="jh-url"
          value=${join.hubUrl}
          onInput=${(e) => setJoin({ ...join, hubUrl: e.currentTarget.value })}
          placeholder="http://hub-pc:3155"
          required
        />
      </div>
      <div class="field">
        <label for="jh-token">Member token</label>
        <input
          id="jh-token"
          type="password"
          value=${join.token}
          onInput=${(e) => setJoin({ ...join, token: e.currentTarget.value })}
          autocomplete="off"
          required
        />
      </div>
      <button class="btn primary" disabled=${!!action.busy}>${action.busy || 'Join hub'}</button>
    </form>`}
    <${ActionStatus} action=${action} />`;
}

// ---------------------------------------------------------------- step 1: coding agents

export function AgentsStep() {
  const [clis, setClis] = useState(null);
  const action = usePageAction();
  const load = () =>
    action.run('Checking…', async () => {
      const r = await actionRequest('api/clis', undefined, 'Select Check again to retry.');
      setClis(r.json.data.filter((c) => c.kind === 'agent'));
      return 'Coding agents checked.';
    });
  useEffect(() => void load(), []);
  return html` <p class="lead">
      Coding agents found on this computer. Each one signs in by itself; Conclave never stores or sends their logins.
    </p>
    <div class="pg-actions"><button class="btn" disabled=${!!action.busy} onClick=${load}>Check again</button></div>
    <${ActionStatus} action=${action} />
    ${clis?.length === 0 &&
    html`<p class="pg-none">No coding agents found. Install one on this computer, then check again.</p>`}
    ${clis &&
    html`<ul class="list grid2">
      ${clis.map(
        (c) =>
          html`<li key=${c.id} class="panel">
            <span class="name">${c.label}</span>
            ${c.installed
              ? html`<div><span class="badge good">Installed</span></div>`
              : html`<span class="meta"
                  >Not installed${c.installCommand ? html`<br /><code>${c.installCommand}</code>` : ''}</span
                >`}
          </li>`
      )}
    </ul>`}
    <p class="hint">Installing is up to you: run the command in a terminal, then select Check again.</p>`;
}

// ---------------------------------------------------------------- step 2: models

function modelNextStep(tier, inWizard) {
  if (inWizard) return `In First agents, choose the ${tier} tier for a new worker.`;
  return html`Open <a href="agents">Agents</a> and choose the ${tier} tier when creating a worker. OpenCode must be
    installed on this computer.`;
}

function EndpointForm({ idPrefix, title, badge, badgeWarn, intro, fields, onSave, inWizard }) {
  const [vals, setVals] = useState(Object.fromEntries(fields.map((f) => [f.key, f.value || ''])));
  const [msg, setMsg] = useState({});
  const [phase, setPhase] = useState('');
  const lock = useRef(false);
  const secret = fields.some((f) => f.type === 'password');
  async function submit(e) {
    e.preventDefault();
    if (lock.current || fields.some((f) => !vals[f.key].trim())) return;
    lock.current = true;
    setPhase('Saving…');
    setMsg({});
    try {
      const res = await onSave(vals, () => setPhase(secret ? 'Checking the key…' : 'Checking the address…'));
      setMsg(res);
      if (res.count > 0 && secret) {
        setVals((cur) => Object.fromEntries(fields.map((f) => [f.key, f.type === 'password' ? '' : cur[f.key]])));
      }
    } finally {
      lock.current = false;
      setPhase('');
    }
  }
  return html`<form class="panel" onSubmit=${submit}>
    <div class="row-head">
      <h3>${title}</h3>
      ${badge && html`<span class=${'badge' + (badgeWarn ? ' warn' : '')}>${badge}</span>`}
    </div>
    <p class="hint">${intro}</p>
    ${fields.map(
      (f) =>
        html`<div class="field" key=${f.key}>
          <label for=${idPrefix + '-' + f.key}>${f.label}</label>
          <input
            id=${idPrefix + '-' + f.key}
            type=${f.type || 'text'}
            value=${vals[f.key]}
            placeholder=${f.placeholder || ''}
            onInput=${(e) => setVals({ ...vals, [f.key]: e.currentTarget.value })}
            disabled=${!!phase}
            autocomplete="off"
            required
          />
        </div>`
    )}
    <div class="pg-actions">
      <button class="btn primary" disabled=${!!phase}>${phase || 'Save and find models'}</button>
    </div>
    <${Msg} err=${msg.err} ok=${phase || msg.ok} />
    ${msg.count > 0 && html`<p class="hint model-next">${modelNextStep(secret ? 'Free' : 'Local', inWizard)}</p>`}
  </form>`;
}

function OpenCodeZenCard({ provider, zen, onRefresh, action, inWizard }) {
  return html`<div class="panel">
    <div class="row-head">
      <h3>${provider.label}</h3>
      <span class="badge warn">${provider.tierBadge}</span>
    </div>
    <p class="hint">${provider.intro}</p>
    ${zen === null
      ? html`<p class="hint">Checking OpenCode Zen models…</p>`
      : !zen.installed
        ? html`<p class="hint">OpenCode CLI is not installed on this computer.</p>`
        : zen.models.length === 0
          ? html`<p class="hint">No <code>-free</code> models reported by <code>opencode models opencode</code>.</p>`
          : html`<ul class="list compact">
              ${zen.models.map((m) => html`<li key=${m} class="row"><code>${m}</code></li>`)}
            </ul>`}
    <button type="button" class="btn" disabled=${!!action.busy} onClick=${onRefresh}>
      ${action.busy || 'Find models'}
    </button>
    <${ActionStatus} action=${action} />
    ${zen?.models.length > 0 && html`<p class="hint">${modelNextStep('Free', inWizard)}</p>`}
  </div>`;
}

export function ModelsStep({ inWizard = false }) {
  const [list, setList] = useState([]);
  const [zen, setZen] = useState(null);
  const listAction = usePageAction();
  const zenAction = usePageAction();
  const load = () =>
    listAction.run('Loading…', async () => {
      const r = await actionRequest('api/model-endpoints', undefined, 'Reload the page to try again.');
      setList(Array.isArray(r.json) ? r.json : (r.json?.data ?? []));
    });
  const loadZen = () =>
    zenAction.run('Checking…', async () => {
      const r = await actionRequest(
        'api/model-endpoints/opencode-zen/models',
        undefined,
        'Select Find models to retry.'
      );
      const info = r.json.data ?? { installed: false, models: [] };
      setZen(info);
      if (!info.installed) return 'Install OpenCode CLI on this computer, then try again.';
      const count = info.models.length;
      return count > 0
        ? `${count} free model${count === 1 ? '' : 's'} found.`
        : 'No eligible models found. Check which models the provider makes available.';
    });
  useEffect(() => {
    void load();
    void loadZen();
  }, []);
  const saved = (res) => (void load(), res);
  const byId = new Map(list.map((h) => [h.id, h]));
  return html` <p class="lead">
      Optional. Extra models for agents that should not use your paid plans. Free cloud tiers are worker-only and never
      run in sensitive workspaces.
    </p>
    <${ActionStatus} action=${listAction} />
    ${list.length > 0 &&
    html`<ul class="list grid2">
      ${list.map((h) => {
        const provider = freeProviderForEndpoint(h);
        return html`<li key=${h.id} class="panel endpoint-summary">
          <strong>${h.label}</strong>
          ${provider && html`<span class=${'badge' + (provider.mayTrain ? ' warn' : '')}>${provider.tierBadge}</span>`}
          <span class="meta">${h.apiKeySet ? 'key saved · ' : ''}${(h.models || []).length} models</span>
        </li>`;
      })}
    </ul>`}
    <div class="grid2 model-options">
      <${EndpointForm}
        idPrefix="ep-credits"
        title="Conclave Credits (Unified Gateway)"
        badge="All models"
        inWizard=${inWizard}
        intro="One prepaid key for Claude, GPT, Gemini, and DeepSeek with automatic spend caps. Or use your own keys/subscriptions below."
        fields=${[
          {
            key: 'baseUrl',
            label: 'Gateway URL',
            value: byId.get('conclave-credits')?.baseUrl || 'https://api.conclave.cloud/v1',
          },
          {
            key: 'apiKey',
            label: 'Gateway key',
            type: 'password',
            placeholder: byId.get('conclave-credits')?.apiKeySet
              ? 'Key saved (enter new sk-conclave-… to replace)'
              : 'sk-conclave-…',
          },
        ]}
        onSave=${async (v, check) =>
          saved(
            await saveModelEndpoint(
              {
                id: 'conclave-credits',
                label: 'Conclave Credits',
                baseUrl: v.baseUrl.trim().replace(/\/+$/, ''),
                ...(v.apiKey.trim() ? { apiKey: v.apiKey.trim() } : {}),
                authStyle: 'bearer',
                freeModelsOnly: false,
              },
              check
            )
          )}
      />
      ${FREE_CLOUD_PROVIDERS.map((p) => {
        if (!p.needsKey) {
          return html`<${OpenCodeZenCard}
            key=${p.id}
            provider=${p}
            zen=${zen}
            onRefresh=${loadZen}
            action=${zenAction}
            inWizard=${inWizard}
          />`;
        }
        const existing = byId.get(p.id);
        return html`<${EndpointForm}
          key=${p.id}
          idPrefix=${'ep-' + p.id}
          title=${p.label}
          inWizard=${inWizard}
          badge=${p.tierBadge}
          badgeWarn=${p.mayTrain}
          intro=${p.intro}
          fields=${[
            {
              key: 'apiKey',
              label: p.keyLabel,
              type: 'password',
              placeholder: existing?.apiKeySet
                ? `Key saved (enter new ${p.keyPrefixHint} to replace)`
                : p.keyPrefixHint,
            },
          ]}
          onSave=${async (v, check) =>
            saved(
              await saveModelEndpoint(
                {
                  id: p.id,
                  label: p.label,
                  baseUrl: p.baseUrl,
                  apiKey: v.apiKey.trim(),
                  authStyle: 'bearer',
                  freeModelsOnly: p.freeModelsOnly,
                },
                check
              )
            )}
        />`;
      })}
      <${EndpointForm}
        idPrefix="ep-local"
        title="Local model server"
        inWizard=${inWizard}
        intro="llama.cpp, llama-swap, Ollama or any OpenAI-compatible server on your network."
        fields=${[
          { key: 'baseUrl', label: 'Address', value: byId.get('local-llama')?.baseUrl || 'http://127.0.0.1:8080' },
        ]}
        onSave=${async (v, check) =>
          saved(
            await saveModelEndpoint(
              {
                id: 'local-llama',
                label: 'Local model',
                // The server appends /v1 itself (custom-model-hosts.ts: baseUrl is the root).
                baseUrl: v.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, ''),
              },
              check
            )
          )}
      />
    </div>`;
}

// ---------------------------------------------------------------- step 3: computers

export function AddComputer({
  onDone,
  title = 'Add a computer',
  submit = 'Create its join token',
  linkToComputers = false,
}) {
  const [name, setName] = useState('');
  const [token, setToken] = useState(null);
  const action = usePageAction();
  async function addComputer(e) {
    e.preventDefault();
    action.run('Creating token…', async () => {
      const r = await actionRequest(
        'api/hub/members',
        { method: 'POST', body: { name: name.trim() } },
        'Check the computer name and try again.'
      );
      setToken({ name: r.json.data.name, token: r.json.data.token });
      setName('');
      void onDone();
    });
  }

  return html`<form class="panel" onSubmit=${addComputer}>
    <h3>${title}</h3>
    <div class="field">
      <label for="mc-name">Computer name</label>
      <input
        id="mc-name"
        value=${name}
        onInput=${(e) => setName(e.currentTarget.value)}
        placeholder="e.g. office-pc"
        required
      />
    </div>
    <div class="pg-actions">
      <button class="btn primary" disabled=${!!action.busy || !name.trim()}>${action.busy || submit}</button>
    </div>
    ${token &&
    html`<div class="token" role="status">
      <p>Token for <strong>${token.name}</strong>. It is shown <strong>only once</strong>: copy it now.</p>
      <code class="secret">${token.token}</code>
      <p class="hint">
        On that computer, open Conclave's setup, choose "Extra computer (joins a hub)" and paste this hub's address and
        the token.
      </p>
      ${linkToComputers && html`<a href="computers">Check the connection in Computers</a>`}
    </div>`}
    <${ActionStatus} action=${action} />
  </form>`;
}

export function ComputersStep() {
  const [members, setMembers] = useState([]);
  const action = usePageAction();
  const load = () =>
    action.run('Loading…', async () => {
      const r = await actionRequest('api/hub/members', undefined, 'Reload the page to try again.');
      setMembers(r.json.data);
    });
  useEffect(() => void load(), []);
  return html`<p class="lead">
      This computer is the hub. Optional: let other computers join it and run agent work. You can do this later too.
    </p>
    <${ActionStatus} action=${action} />
    ${members.length > 0 &&
    html`<ul class="list grid2">
      ${members.map(
        (m) =>
          html`<li key=${m.id} class="panel"><span class="name">${m.name}</span><span class="meta">${m.id}</span></li>`
      )}
    </ul>`}
    <${AddComputer} onDone=${load} title="Add a member computer" submit="Create its token" linkToComputers=${true} />`;
}

// ---------------------------------------------------------------- step 4: first agents

const TIER_HINT = {
  subscription: 'Your paid plans. Conclave moves to the next one as quota runs out.',
  free: 'Free cloud models (OpenRouter, Groq, Gemini, NVIDIA, OpenCode Zen). Rate-limited; Conclave rotates them. Workers only.',
  local: 'Models on this computer or your network. No quota, only speed.',
};
const MAX_AGENTS = 8;
let rowSeq = 0;
const newRow = (t) => ({ ...t, key: t.key ?? `r${++rowSeq}` });

/**
 * Team step. The wizard's Next creates the team (`onNext`), so there is one way forward; Skip moves on
 * without agents. Exactly one agent is the lead. A tier becomes the agent's whole chain of that tier;
 * the auto-router picks inside it by quota left.
 */
function TeamStep({ onNext }) {
  const [clis, setClis] = useState([]);
  const [endpoints, setEndpoints] = useState([]);
  const [zenModels, setZenModels] = useState([]);
  const [existing, setExisting] = useState(null);
  const [rows, setRows] = useState(() => presetRows('software').map(newRow));
  const [preset, setPreset] = useState('software');
  const cat = useRoles();
  const roleOf = (id) => cat.roles.find((x) => x.id === id);
  const [naming, setNaming] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    api('api/clis').then((r) => r.ok && setClis(r.json.data.filter((c) => c.kind === 'agent' && c.installed)));
    api('api/model-endpoints').then((r) => r.ok && setEndpoints(r.json.data));
    api('api/model-endpoints/opencode-zen/models').then((r) => r.ok && setZenModels(r.json?.data?.models ?? []));
    api('api/agents').then((r) => setExisting(r.ok ? r.json.data : []));
  }, []);

  const options = tierOptions(clis, endpoints, zenModels);
  const set = (key, patch) =>
    setRows((rs) =>
      rs.map((r) => {
        if (r.key === key) {
          const next = { ...r, ...patch };
          if (next.position === 'lead' && next.tier === 'free') {
            next.tier = options.subscription.length ? 'subscription' : 'local';
          }
          return next;
        }
        // One lead: picking Lead for a row makes the old lead a reviewer.
        return patch.position === 'lead' && r.position === 'lead' ? { ...r, position: 'reviewer' } : r;
      })
    );

  async function newName(key) {
    setNaming(key);
    const r = await api('api/conclave/random-name');
    setNaming('');
    if (r.ok) set(key, { name: r.json.data.name });
  }

  async function create() {
    setErr('');
    if (!rows.length) return true;
    const badLead = rows.find((r) => r.position === 'lead' && r.tier === 'free');
    if (badLead)
      return (setErr(`${badLead.name || 'Lead'}: free-tier agents are workers only and cannot be the lead.`), false);
    const missing = rows.find((r) => !r.name.trim() || !options[r.tier].length);
    if (missing)
      return (
        setErr(
          !missing.name.trim()
            ? 'Every agent needs a name.'
            : `${missing.name}: nothing is set up for the ${missing.tier} tier. Pick another tier.`
        ),
        false
      );
    // The lead goes first: teamOrg makes the first id the one the others report to.
    const ordered = [...rows].sort((a, b) => (b.position === 'lead') - (a.position === 'lead'));
    const existingByName = new Map((existing || []).map((a) => [a.name.trim().toLowerCase(), a.id]));
    const ids = [];
    for (const row of ordered) {
      const existingId = existingByName.get(row.name.trim().toLowerCase());
      if (existingId) {
        ids.push(existingId);
        continue;
      }
      const chain = options[row.tier].map((o) => o.choice);
      const r = await api('api/agents', {
        method: 'POST',
        body: {
          name: row.name.trim(),
          ...(roleOf(row.position) ? { roleId: row.position } : { role: row.position }),
          preferredCli: chain[0].cli,
          preferredModel: chain[0].model,
          cliChain: chain,
          tier: row.tier === 'local' ? 'local' : 'premium',
          avatar: `notionists:${row.name.trim()}`,
        },
      });
      if (!r.ok) return (setErr(`${row.name}: ${errorText(r, 'could not be created.')}`), false);
      ids.push(r.json.data.id);
    }
    const org = await api('api/org');
    const put = await api('api/org', { method: 'PUT', body: teamOrg(org.ok ? org.json.data : {}, ids) });
    if (!put.ok) return (setErr(errorText(put, 'Agents created, but the org chart was not saved.')), false);
    return true;
  }

  const hasAgents = existing && existing.length > 0;
  // Every render: `create` closes over the current rows. The wizard keeps the function in a ref.
  useEffect(() => {
    onNext?.(hasAgents || existing === null ? null : { label: rows.length ? 'Create team' : 'Next', run: create });
  });
  useEffect(() => () => onNext?.(null), []);

  if (hasAgents) {
    return html`<p class="lead">You already have a team. Change it later on the Agents page.</p>
      <ul class="list">
        ${existing.map(
          (a) =>
            html`<li key=${a.id} class="row">
              <img class="av" src=${agentAvatar(a)} alt="" width="36" height="36" />
              <span class="name">${a.name}</span><span class="meta">${a.role}</span>
            </li>`
        )}
      </ul>`;
  }
  return html`<div class="stack">
    <p class="lead">
      Start with a small team. The lead plans and hands work to the others. Conclave picks the model for each task
      inside the agent's tier, by quota left.
    </p>
    ${clis.length === 0 &&
    html`<p class="error" role="alert">No coding agent is installed yet. Go back one step, or skip this one.</p>`}
    <div class="field">
      <label for="tm-preset">Kind of project</label>
      <select
        id="tm-preset"
        value=${preset}
        onChange=${(e) => {
          setPreset(e.currentTarget.value);
          setRows(presetRows(e.currentTarget.value).map(newRow));
        }}
      >
        ${TEAM_PRESETS.map(([v, label]) => html`<option key=${v} value=${v}>${label}</option>`)}
      </select>
      <p class="hint">Each role brings its own personality and skills. You can change all of it later.</p>
    </div>
    <ul class="team" aria-label="Agents">
      ${rows.map(
        (row) =>
          html`<li class="team-row" key=${row.key}>
            <img class="av" src=${avatarUrl('notionists', row.name || row.key)} alt="" width="44" height="44" />
            <div class="field">
              <label for=${'tm-n-' + row.key}>Name</label>
              <div class="name-row">
                <input
                  id=${'tm-n-' + row.key}
                  value=${row.name}
                  onInput=${(e) => set(row.key, { name: e.currentTarget.value })}
                  maxlength="60"
                  autocomplete="off"
                />
                <button
                  type="button"
                  class="icon-btn"
                  onClick=${() => newName(row.key)}
                  disabled=${naming === row.key}
                  aria-label=${'Suggest another name for ' + (row.name || 'this agent')}
                  title="Suggest a name"
                >
                  ${naming === row.key ? '…' : '↻'}
                </button>
              </div>
            </div>
            <div class="field">
              <label for=${'tm-p-' + row.key}>Role</label>
              <select
                id=${'tm-p-' + row.key}
                value=${row.position}
                onChange=${(e) => set(row.key, { position: e.currentTarget.value })}
              >
                ${!roleOf(row.position) && html`<option value=${row.position}>${row.position}</option>`}
                <${RoleOptions} cat=${cat} />
              </select>
            </div>
            <div class="field">
              <label for=${'tm-t-' + row.key}>Tier</label>
              <select
                id=${'tm-t-' + row.key}
                value=${row.tier}
                onChange=${(e) => set(row.key, { tier: e.currentTarget.value })}
              >
                ${TIERS.map(
                  ([v, label]) =>
                    html`<option
                      value=${v}
                      disabled=${options[v].length === 0 || (row.position === 'lead' && v === 'free')}
                    >
                      ${label}${row.position === 'lead' && v === 'free'
                        ? ' (workers only)'
                        : options[v].length === 0
                          ? ' (not set up)'
                          : ''}
                    </option>`
                )}
              </select>
            </div>
            <button
              type="button"
              class="icon-btn remove"
              onClick=${() => setRows((rs) => rs.filter((r) => r.key !== row.key))}
              aria-label=${'Remove ' + (row.name || 'this agent')}
              title="Remove"
            >
              ×
            </button>
            <p class="team-note">${roleOf(row.position)?.does ?? ''} <span>${TIER_HINT[row.tier]}</span></p>
          </li>`
      )}
    </ul>
    ${rows.length < MAX_AGENTS &&
    html`<button
      type="button"
      class="add-row"
      onClick=${() =>
        setRows((rs) => [
          ...rs,
          newRow({
            name: '',
            position: rs.some((r) => r.position === 'lead') ? 'reviewer' : 'lead',
            tier: 'subscription',
          }),
        ])}
    >
      + Add agent
    </button>`}
    <${Msg} err=${err} />
  </div>`;
}

// ---------------------------------------------------------------- step 5: profile (every user)

function randomSeeds(base) {
  return Array.from({ length: 6 }, (_, i) => (i === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 7)}`));
}

export function ProfileStep({ me, onSaved, saveLabel = 'Save profile' }) {
  const isAdmin = me.role === 'admin';
  const tzs = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const [p, setP] = useState({
    displayName: me.username,
    avatar: { style: 'notionists', seed: me.username },
    language: LANGUAGES.some(([v]) => v === navigator.language)
      ? navigator.language
      : (navigator.language || 'en').split('-')[0],
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  });
  const [seeds, setSeeds] = useState(randomSeeds(me.username));
  const [about, setAbout] = useState('');
  const action = usePageAction();

  useEffect(() => {
    api('api/conclave/profile').then((r) => {
      const saved = r.ok && r.json.data.profile;
      if (saved) {
        setP(saved);
        setSeeds(randomSeeds(saved.avatar.seed));
      }
    });
    if (isAdmin)
      api('api/agents/user-profile').then((r) => r.ok && setAbout(r.json.data.entries.map((e) => e.text).join('\n\n')));
  }, []);

  const langs = LANGUAGES.some(([v]) => v === p.language) ? LANGUAGES : [...LANGUAGES, [p.language, p.language]];

  function save(e) {
    e.preventDefault();
    action.run('Saving…', async () => {
      const r = await actionRequest(
        'api/conclave/profile',
        { method: 'PUT', body: p },
        'Check your display name and try again.'
      );
      if (isAdmin) {
        const entries = about
          .split(/\n\s*\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        try {
          await actionRequest(
            'api/agents/user-profile',
            { method: 'PUT', body: { entries } },
            'Check the About you text and try again.'
          );
        } catch (err) {
          throw new Error(`Display profile saved. ${err.message}`);
        }
      }
      await onSaved(r.json.data.profile);
      return 'Profile saved. Agents will use these preferences.';
    });
  }

  return html`<form onSubmit=${save} class="stack">
    <section class="panel">
      <div class="profile-head">
        <img class="av big" src=${avatarUrl(p.avatar.style, p.avatar.seed)} alt="Your avatar" width="96" height="96" />
        <div class="field grow">
          <label for="pf-name">Display name</label>
          <input
            id="pf-name"
            value=${p.displayName}
            onInput=${(e) => setP({ ...p, displayName: e.currentTarget.value })}
            maxlength="60"
            required
          />
          <span class="hint">How agents and other people see you.</span>
        </div>
      </div>

      <div class="grid2">
        <div class="field">
          <label for="pf-lang">Language</label>
          <select id="pf-lang" value=${p.language} onChange=${(e) => setP({ ...p, language: e.currentTarget.value })}>
            ${langs.map(([v, l]) => html`<option value=${v}>${l}</option>`)}
          </select>
          <span class="hint">Agents answer you in this language.</span>
        </div>
        <div class="field">
          <label for="pf-tz">Time zone</label>
          ${tzs.length
            ? html`<select
                id="pf-tz"
                value=${p.timezone}
                onChange=${(e) => setP({ ...p, timezone: e.currentTarget.value })}
              >
                ${tzs.map((z) => html`<option value=${z}>${z}</option>`)}
              </select>`
            : html`<input
                id="pf-tz"
                value=${p.timezone}
                onInput=${(e) => setP({ ...p, timezone: e.currentTarget.value })}
              />`}
        </div>
      </div>
    </section>
    <section class="panel">
      <fieldset class="bare">
        <legend>Avatar style</legend>
        <div class="pick-grid" role="radiogroup" aria-label="Avatar style">
          ${AVATAR_STYLES.map(
            (s) =>
              html`<button
                type="button"
                role="radio"
                aria-checked=${p.avatar.style === s}
                class=${'pick' + (p.avatar.style === s ? ' on' : '')}
                onClick=${() => setP({ ...p, avatar: { ...p.avatar, style: s } })}
              >
                <img src=${avatarUrl(s, p.avatar.seed)} alt="" width="56" height="56" /><span
                  >${s.replace('-', ' ')}</span
                >
              </button>`
          )}
        </div>
      </fieldset>
      <fieldset class="bare">
        <legend>Pick a face</legend>
        <div class="pick-row" role="radiogroup" aria-label="Face">
          ${seeds.map(
            (seed, i) =>
              html`<button
                type="button"
                role="radio"
                aria-checked=${p.avatar.seed === seed}
                aria-label=${'Face ' + (i + 1)}
                class=${'pick' + (p.avatar.seed === seed ? ' on' : '')}
                onClick=${() => setP({ ...p, avatar: { ...p.avatar, seed } })}
              >
                <img src=${avatarUrl(p.avatar.style, seed)} alt="" width="56" height="56" />
              </button>`
          )}
          <button type="button" class="btn" onClick=${() => setSeeds(randomSeeds(p.avatar.seed))}>More faces</button>
        </div>
      </fieldset>
    </section>
    ${isAdmin &&
    html`<div class="field">
      <label for="pf-about">About you, and how agents should work with you</label>
      <textarea
        id="pf-about"
        rows="5"
        maxlength="1300"
        value=${about}
        onInput=${(e) => setAbout(e.currentTarget.value)}
        aria-describedby="pf-about-hint"
        placeholder="e.g. Backend developer. Explain trade-offs briefly. Never push without asking."
      ></textarea>
      <span id="pf-about-hint" class="hint"
        >Every agent reads this (it is the shared USER.md memory). One fact per paragraph. Do not put passwords or keys
        here.</span
      >
    </div>`}

    <${ActionStatus} action=${action} />
    <div class="pg-actions">
      <button class="btn primary" disabled=${!!action.busy}>${action.busy || saveLabel}</button>
    </div>
  </form>`;
}

// ---------------------------------------------------------------- wizard frame

export function Wizard({ me, onDone }) {
  const stored = Number(localStorage.getItem(STEP_KEY));
  const [role, setRole_] = useState(localStorage.getItem(ROLE_KEY) === 'member' ? 'member' : 'hub');
  const [member, setMember] = useState(null);
  const steps = STEPS[role];
  const [i, setI] = useState(Number.isInteger(stored) && stored >= 0 && stored < steps.length ? stored : 0);
  const [err, setErr] = useState('');
  // A step may take over Next (the team step creates its agents there): { label, run } → run() true = go on.
  const nextRun = useRef(null);
  const [nextLabel, setNextLabel] = useState(null);
  const [moving, setMoving] = useState(false);
  const onNext = (spec) => {
    nextRun.current = spec?.run ?? null;
    setNextLabel(spec?.label ?? null);
  };
  async function next() {
    if (nextRun.current) {
      setMoving(true);
      try {
        if (!(await nextRun.current())) return;
      } catch {
        setErr('Could not finish this step. Check the connection to Conclave and try again.');
        return;
      } finally {
        setMoving(false);
      }
    }
    go(i + 1);
  }
  const loadMember = () =>
    api('api/member').then((r) => {
      if (!r.ok) return;
      setMember(r.json.data);
      if (r.json.data.configured) setRole('member');
    });
  useEffect(() => void loadMember(), []);
  function setRole(r) {
    localStorage.setItem(ROLE_KEY, r);
    setRole_(r);
    setI((prev) => {
      const clamped = Math.min(prev, STEPS[r].length - 1);
      localStorage.setItem(STEP_KEY, String(clamped));
      return clamped;
    });
  }
  const go = (n) => {
    localStorage.setItem(STEP_KEY, String(n));
    setI(n);
    setErr('');
    window.scrollTo(0, 0);
  };
  async function finish(profile) {
    await actionRequest(
      'api/conclave/setup-done',
      { method: 'POST', body: {} },
      'Select Save and finish setup to try again.'
    );
    localStorage.removeItem(STEP_KEY);
    localStorage.removeItem(ROLE_KEY);
    onDone(profile);
  }
  async function quickSkip() {
    setMoving(true);
    setErr('');
    try {
      await finish(null);
    } catch (e) {
      setErr(e?.message || 'Could not finish setup.');
    } finally {
      setMoving(false);
    }
  }
  const stepIndex = Math.min(i, steps.length - 1);
  const [key, title] = steps[stepIndex];
  const canSkip = !!nextLabel || key === 'agents' || key === 'models' || key === 'computers';
  // A member must have joined before it goes on: its other steps assume a hub to work for.
  const blocked = key === 'role' && role === 'member' && !member?.configured;
  const body = {
    role: html`<${RoleStep} role=${role} setRole=${setRole} member=${member} onJoined=${loadMember} />`,
    agents: html`<${AgentsStep} />`,
    models: html`<${ModelsStep} inWizard=${true} />`,
    computers: html`<${ComputersStep} />`,
    team: html`<${TeamStep} onNext=${onNext} />`,
    profile: html`<${ProfileStep} me=${me} onSaved=${finish} saveLabel="Save and finish setup" />`,
  }[key];

  return html`<main class="page wizard">
    <nav aria-label="Setup steps">
      <ol class="steps">
        ${steps.map(
          ([k, t], n) =>
            html`<li
              key=${k}
              class=${n === stepIndex ? 'now' : n < stepIndex ? 'done' : ''}
              aria-current=${n === stepIndex ? 'step' : undefined}
            >
              <button
                type="button"
                disabled=${moving || (blocked && n > stepIndex) || (n > stepIndex + 1 && !canSkip)}
                onClick=${() => go(n)}
              >
                <span class="num">${n < stepIndex ? '✓' : n + 1}</span><span class="label">${t}</span>
              </button>
            </li>`
        )}
      </ol>
    </nav>
    <section aria-labelledby="wz-h" class="stack wz-body">
      <h1 id="wz-h">${title}</h1>
      ${body}
      <${Msg} err=${err} />
      <div class="wz-foot">
        ${stepIndex > 0 &&
        html`<button type="button" class="btn" disabled=${moving} onClick=${() => go(stepIndex - 1)}>Back</button>`}
        ${role !== 'member' &&
        stepIndex < steps.length - 1 &&
        html`<button type="button" class="btn ghost" disabled=${moving} onClick=${quickSkip}>Skip setup</button>`}
        <span class="spacer"></span>
        ${stepIndex < steps.length - 1 &&
        canSkip &&
        html`<button type="button" class="btn ghost" disabled=${moving || blocked} onClick=${() => go(stepIndex + 1)}>
          Skip
        </button>`}
        ${stepIndex < steps.length - 1 &&
        html`<button type="button" class="btn primary" disabled=${blocked || moving} onClick=${next}>
          ${moving ? 'Working…' : nextLabel || 'Next'}
        </button>`}
      </div>
    </section>
  </main>`;
}
