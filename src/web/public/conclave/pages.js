/**
 * @fileoverview Conclave global pages, reached from the workspace bar (docs/conclave/UI_MAPPING.md, pages
 * 10-18): Activity (approvals + recent events), Task board, Agents (list + one agent's tabs), Skills,
 * Learning, Usage, Computers, Settings, Sessions. Every page reads the existing API (quota floors use
 * GET/PUT /api/agents/quota). Everything an agent or a pane supplied renders as text.
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { BASE, link, navigate } from './router.js';
import { subscribe } from './events.js';
import { NOTIFY0, refreshNotifyPrefs } from './notify.js';
import { agentAvatar } from './workspaces.js';
import {
  AVATAR_STYLES,
  AgentsStep,
  ComputersStep,
  ModelsStep,
  ProfileStep,
  RoleOptions,
  avatarUrl,
  isFreeTierAgent,
  useRoles,
} from './wizard.js';
import { AnimatedAvatar, tileBackground } from './meeting.js';
import { CharacterEditor } from './character/editor.js';
import { QUALITY } from './character/player.js';
import { meetingSound } from './meeting-audio.js';

const enc = encodeURIComponent;
const data = (r) => (r.ok ? (r.json?.data ?? r.json) : null);
const ago = (ts) => {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString();
};

/** Loads `path` once (and again on `deps`), returns [value, reload]. null while loading; no path = nothing loads. */
function useApi(path, deps = []) {
  const [v, setV] = useState(null);
  const load = () =>
    path && api(path).then((r) => setV(data(r) ?? (r.ok ? [] : { error: errorText(r, 'Could not load.') })));
  useEffect(() => {
    load();
  }, deps);
  return [v, load];
}
const loading = (v) => v === null && html`<p class="hint">Loading…</p>`;
const failed = (v) => v && v.error && html`<p class="error" role="alert">${v.error}</p>`;

function useAgents() {
  const [list, reload] = useApi('api/agents');
  const arr = Array.isArray(list) ? list : [];
  return [arr, new Map(arr.map((a) => [a.id, a])), reload, list];
}
const who = (agents, id) => (id === 'human' || !id ? 'you' : (agents.get(id)?.name ?? id));

function Tabs({ tabs, tab, setTab, label }) {
  return html`<div class="pg-tabs" role="tablist" aria-label=${label}>
    ${tabs.map(
      (t) =>
        html`<button
          key=${t}
          role="tab"
          aria-selected=${t === tab}
          class=${t === tab ? 'on' : ''}
          onClick=${() => setTab(t)}
        >
          ${t}
        </button>`
    )}
  </div>`;
}

/** Page title with its one-line lead on the left and the page's own buttons or filters on the right. */
function PageHead({ title, lead, children }) {
  return html`<div class="pg-head">
    <div class="pg-head-text">
      <h1>${title}</h1>
      ${lead && html`<p class="lead">${lead}</p>`}
    </div>
    ${children}
  </div>`;
}

/** Second column next to the workspace bar (Agents, Sessions, Settings): title row, then the list. */
/** A page or section with nothing to show yet: what goes here, and the one thing to do about it. */
function Empty({ title, children, action }) {
  return html`<div class="pg-empty">
    <strong>${title}</strong>
    ${children && html`<p>${children}</p>`} ${action}
  </div>`;
}

function SideNav({ label, title, action, children }) {
  return html`<nav class="pg-nav" aria-label=${label}>
    <div class="pg-nav-head">
      <h1>${title}</h1>
      ${action}
    </div>
    ${children}
  </nav>`;
}

// ------------------------------------------------------------------------------------------- Activity

/** One approval: what the agent asks, its options (only those the server parsed), open its terminal. */
function ApprovalCard({ a, onDone }) {
  const [err, setErr] = useState('');
  const answer = async (body) => {
    const r = await api(`api/approvals/${enc(a.id)}/answer`, { method: 'POST', body });
    if (r.ok) onDone();
    else setErr(errorText(r, 'The answer did not reach the agent.'));
  };
  return html`<li class="pg-card pg-ask">
    <div class="pg-card-head">
      <strong>${a.sessionName}</strong>
      <span class="meta"
        >${a.kind === 'permission' ? 'Permission' : a.kind === 'question' ? 'Question' : 'Waiting'} ·
        ${ago(a.createdAt)}${a.cwd ? ` · ${a.cwd}` : ''}</span
      >
    </div>
    ${(a.toolName || a.toolSummary || a.message) &&
    html`<code class="pg-cmd">${[a.toolName, a.toolSummary || a.message].filter(Boolean).join(': ')}</code>`}
    ${a.context &&
    html`<details>
      <summary>What the terminal shows</summary>
      <pre class="pg-pre">${a.context}</pre>
    </details>`}
    <div class="pg-actions">
      ${a.answerInTerminal
        ? html`<span class="meta">Answer this one in its terminal.</span>`
        : a.options?.length
          ? a.options.map(
              (o) =>
                html`<button
                  key=${o.n}
                  class=${'btn small' + (o.n === 1 ? ' primary' : '')}
                  onClick=${() => answer({ action: 'option', option: o.n })}
                >
                  ${o.label}
                </button>`
            )
          : a.kind !== 'idle' &&
            html`<button class="btn small primary" onClick=${() => answer({ action: 'approve' })}>Approve</button>
              <button class="btn small" onClick=${() => answer({ action: 'deny' })}>Deny</button>`}
      <a class="btn small" href=${BASE + 'session/' + enc(a.sessionId)} target="_blank" rel="noopener"
        >Open its terminal</a
      >
      <button
        class="btn small"
        onClick=${() => api(`api/approvals/${enc(a.id)}/dismiss`, { method: 'POST', body: {} }).then(onDone)}
      >
        Dismiss
      </button>
    </div>
    ${err && html`<p class="error" role="alert">${err}</p>`}
  </li>`;
}

export function ActivityPage() {
  const [, agents] = useAgents();
  const [appr, reloadAppr] = useApi('api/approvals');
  const [tasks, reloadTasks] = useApi('api/tasks');
  const [learned] = useApi('api/agents/learned?limit=30');
  const [reminders, reloadReminders] = useApi('api/me/reminders');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const due = (Array.isArray(reminders) ? reminders : []).filter((r) => r.due <= now).sort((a, b) => b.due - a.due);
  const later = (Array.isArray(reminders) ? reminders : []).filter((r) => r.due > now).sort((a, b) => a.due - b.due);
  const doneReminder = (rid) => api(`api/me/reminders/${enc(rid)}`, { method: 'DELETE' }).then(reloadReminders);
  const [chat, setChat] = useState([]); // agents' answers in DMs + meetings, every workspace
  useEffect(() => {
    api('api/workspaces').then(async (r) => {
      if (!r.ok) return;
      const out = [];
      await Promise.all(
        r.json.data.map(async (w) => {
          const base = `api/workspaces/${enc(w.id)}`;
          const [c, m, rp] = await Promise.all([
            api(base + '/channels'),
            api(base + '/meetings'),
            api(base + '/replies?limit=15'),
          ]);
          for (const msg of rp.ok ? rp.json.data : [])
            out.push({
              kind: 'mention',
              at: msg.ts,
              text: `${msg.author.name} replied in your thread in ${w.name}${msg.channel.startsWith('dm-') ? '' : ` #${msg.channel}`}`,
              extra: msg.text,
              href: `/w/${enc(w.id)}/c/${enc(msg.channel)}`,
            });
          for (const mt of (m.ok ? m.json.data : []).slice(0, 10))
            out.push({
              kind: 'meet',
              at: mt.updatedAt ?? mt.createdAt,
              text: `Meeting "${mt.topic}" ${mt.state === 'ended' ? 'ended' : mt.state} in ${w.name}`,
              extra: mt.summary,
              href: `/w/${enc(w.id)}/m/${enc(mt.id)}`,
            });
          const dms = c.ok ? c.json.data.dms : [];
          await Promise.all(
            dms.map((d) =>
              api(`${base}/channels/${enc(d.id)}/messages?limit=5`).then((x) => {
                for (const msg of x.ok ? x.json.data.messages : [])
                  if (msg.author.kind !== 'human')
                    out.push({
                      kind: 'mention',
                      at: msg.ts,
                      text: `${msg.author.name} answered you in ${w.name}`,
                      extra: msg.text,
                      href: `/w/${enc(w.id)}/c/${enc(d.id)}`,
                    });
              })
            )
          );
        })
      );
      setChat(out);
    });
  }, []);
  useEffect(() => {
    const t = setInterval(reloadAppr, 5000);
    const off = subscribe('agent:task', reloadTasks);
    return () => {
      clearInterval(t);
      off();
    };
  }, []);
  const items = appr?.approvals?.filter((a) => a.kind !== 'idle') ?? [];
  const feed = [
    ...(Array.isArray(tasks) ? tasks : []).map((t) => ({
      kind: t.state === 'done' ? 'done' : t.state === 'failed' ? 'failed' : 'task',
      at: t.updatedAt,
      text: `${who(agents, t.to)} ${t.state === 'running' ? 'is working on' : t.state} "${t.title}"${t.from ? ` (from ${who(agents, t.from)})` : ''}`,
      extra: t.reason || t.result?.summary,
    })),
    ...(Array.isArray(learned) ? learned : []).map((e) => ({
      kind: 'skill',
      at: e.at,
      text: `${who(agents, e.agentId)} ${e.status === 'draft' ? 'wrote a skill that waits for your OK' : 'learned'}: ${e.name} v${e.version}`,
      extra: e.blocked,
    })),
    ...chat,
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 40);
  return html`<main class="page wide">
    <${PageHead} title="Activity" lead="Everything that needs you, from every workspace. Approvals first." />
    <h2>Needs your approval${items.length ? ` · ${items.length}` : ''}</h2>
    ${loading(appr)}${failed(appr)}
    ${appr &&
    !appr.error &&
    (items.length
      ? html`<ul class="pg-cards">
          ${items.map((a) => html`<${ApprovalCard} key=${a.id} a=${a} onDone=${reloadAppr} />`)}
        </ul>`
      : html`<p class="pg-none">Nothing waits for your approval.</p>`)}
    ${(due.length > 0 || later.length > 0) &&
    html`<h2>Reminders</h2>
      <ul class="list">
        ${[...due, ...later].map(
          (r) =>
            html`<li key=${r.rid} class=${'row reminder' + (r.due <= now ? ' due' : '')}>
              <a
                href=${`${BASE}w/${enc(r.ws)}/c/${enc(r.channel)}?m=${enc(r.thread ?? r.id)}`}
                onClick=${link(`/w/${enc(r.ws)}/c/${enc(r.channel)}?m=${enc(r.thread ?? r.id)}`)}
              >
                <span class="name"
                  >${r.due <= now
                    ? '⏰ Reminder'
                    : '⏰ ' +
                      new Date(r.due).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}:
                  ${r.author.name}</span
                >
                <span class="meta">${(r.text || '').slice(0, 160)}</span>
              </a>
              <button type="button" class="btn small" onClick=${() => doneReminder(r.rid)}>
                ${r.due <= now ? 'Done' : 'Cancel'}
              </button>
            </li>`
        )}
      </ul>`}
    <h2>Mentions and updates</h2>
    ${feed.length
      ? html`<ul class="pg-feed">
          ${feed.map(
            (f, i) =>
              html`<li key=${i}>
                <span class=${'pg-kind k-' + f.kind} aria-hidden="true"></span>
                <span class="grow"
                  ><span class="name"
                    >${f.href
                      ? html`<a href=${BASE + f.href.slice(1)} onClick=${link(f.href)}>${f.text}</a>`
                      : f.text}</span
                  >${f.extra && html`<span class="meta block">${f.extra.slice(0, 200)}</span>`}</span
                >
                <span class="meta">${ago(f.at)}</span>
              </li>`
          )}
        </ul>`
      : html`<p class="hint">No updates yet.</p>`}
  </main>`;
}

// ------------------------------------------------------------------------------------------- Task board

const COLUMNS = [
  ['Queued', (t) => t.state === 'queued'],
  ['Running', (t) => t.state === 'running'],
  ['Needs you', (t) => t.state === 'failed' || t.state === 'review'],
  ['Done', (t) => t.state === 'done' || t.state === 'cancelled'],
];

export function TaskBoardPage() {
  const [, agents] = useAgents();
  const [tasks, reload] = useApi('api/tasks');
  const [wss] = useApi('api/workspaces');
  const [ws, setWs] = useState('');
  useEffect(() => subscribe('agent:task', reload), []);
  const byCase = new Map((Array.isArray(wss) ? wss : []).map((w) => [w.caseName, w]));
  const list = (Array.isArray(tasks) ? tasks : []).filter((t) => !ws || t.caseName === ws);
  const act = (t, verb, body = {}) => api(`api/tasks/${enc(t.id)}/${verb}`, { method: 'POST', body }).then(reload);
  return html`<main class="page wide">
    <${PageHead} title="Task board" lead="Every task in every workspace. Open one to jump to its thread in #tasks.">
      <div class="field inline">
        <label for="tb-ws">Workspace</label>
        <select id="tb-ws" value=${ws} onChange=${(e) => setWs(e.target.value)}>
          <option value="">All workspaces</option>
          ${(Array.isArray(wss) ? wss : []).map(
            (w) => html`<option key=${w.id} value=${w.caseName}>${w.name}</option>`
          )}
        </select>
      </div>
    <//>
    ${loading(tasks)}${failed(tasks)}
    <div class="pg-board">
      ${COLUMNS.map(([name, test]) => {
        const col = list.filter(test).sort((a, b) => b.updatedAt - a.updatedAt);
        return html`<section key=${name} class=${'pg-col col-' + name.split(' ')[0].toLowerCase()} aria-label=${name}>
          <h2>${name} · ${col.length}</h2>
          ${col.map((t) => {
            const w = byCase.get(t.caseName);
            return html`<article key=${t.id} class="pg-card">
              <div class="row-head">
                <strong>${t.title}</strong>
                ${t.state === 'review' && html`<span class="badge warn">Needs lead check</span>`}
              </div>
              <span class="meta block"
                >${[`${who(agents, t.from)} → ${who(agents, t.to)}`, t.cli, w?.name, ago(t.updatedAt)]
                  .filter(Boolean)
                  .join(' · ')}</span
              >
              ${(t.reason || t.result?.summary) &&
              html`<p class="meta">${(t.result?.summary || t.reason).slice(0, 160)}</p>`}
              <div class="pg-actions">
                ${w &&
                html`<a
                  class="btn small"
                  href=${`${BASE}w/${enc(w.id)}/c/tasks`}
                  onClick=${link(`/w/${enc(w.id)}/c/tasks`)}
                  >Open thread</a
                >`}
                ${(t.state === 'queued' || t.state === 'running') &&
                html`<button class="btn small" onClick=${() => act(t, 'cancel')}>Cancel</button>`}
                ${t.state === 'review' &&
                html`<button class="btn small primary" onClick=${() => act(t, 'accept')}>Accept</button>
                  <button class="btn small" onClick=${() => act(t, 'reject', { reason: 'Needs revision' })}>
                    Reject
                  </button>`}
                ${t.state === 'failed' &&
                html`<button class="btn small primary" onClick=${() => act(t, 'retry')}>Retry</button>`}
              </div>
            </article>`;
          })}
        </section>`;
      })}
    </div>
  </main>`;
}

// ------------------------------------------------------------------------------------------- Agents

function Backup() {
  const [msg, setMsg] = useState('');
  const restore = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    let body;
    try {
      body = JSON.parse(await f.text());
    } catch {
      return setMsg('That file is not an agents backup.');
    }
    const r = await api('api/agents/backup', { method: 'POST', body });
    setMsg(r.ok ? 'Imported. Existing files were kept.' : errorText(r, 'Not imported.'));
  };
  return html`<div class="pg-actions">
    <a class="btn small" href=${BASE + 'api/agents/backup'} download="conclave-agents.json">Back up agents</a>
    <label class="btn small"
      >Import<input type="file" accept=".json,application/json" hidden onChange=${restore}
    /></label>
    <span class="meta">${msg}</span>
  </div>`;
}

/** A new agent: name, role, coding agent. The rest (memory, skills, look) is set on its own page. */
function NewAgent({ onDone }) {
  const [clis] = useApi('api/clis');
  const cat = useRoles();
  const [f, setF] = useState({ name: '', role: '', roleId: '', preferredCli: 'claude' });
  const [msg, setMsg] = useState('');
  const list = (Array.isArray(clis) ? clis : []).filter((c) => c.kind === 'agent' && c.installed);
  const create = async (e) => {
    e.preventDefault();
    const name = f.name.trim();
    const body = {
      name,
      role: f.role.trim(),
      ...(f.roleId && { roleId: f.roleId }),
      preferredCli: f.preferredCli,
      avatar: `${appearance().avatarStyle}:${name}`,
    };
    const r = await api('api/agents', { method: 'POST', body });
    if (!r.ok) return setMsg(errorText(r, 'Not created.'));
    onDone();
    navigate('/agents/' + enc(r.json.data.id));
  };
  return html`<form class="pg-box" onSubmit=${create}>
    <h2>New agent</h2>
    <div class="field">
      <label for="na-n">Name</label
      ><input
        id="na-n"
        required
        maxlength="40"
        value=${f.name}
        onInput=${(e) => setF({ ...f, name: e.target.value })}
      />
    </div>
    <div class="field">
      <label for="na-p">Role</label>
      <select id="na-p" value=${f.roleId} onChange=${(e) => setF({ ...f, roleId: e.target.value })}>
        <option value="">My own (no starter skills)</option>
        <${RoleOptions} cat=${cat} />
      </select>
      ${f.roleId && html`<p class="hint">${cat.roles.find((r) => r.id === f.roleId)?.does}</p>`}
    </div>
    <div class="field">
      <label for="na-r">${f.roleId ? 'Role text (optional)' : 'Role text'}</label
      ><input
        id="na-r"
        maxlength="200"
        placeholder=${f.roleId ? 'Empty: the text of the role above' : 'Developer: writes and tests code'}
        value=${f.role}
        onInput=${(e) => setF({ ...f, role: e.target.value })}
      />
    </div>
    <div class="field">
      <label for="na-c">Coding agent</label>
      <select id="na-c" value=${f.preferredCli} onChange=${(e) => setF({ ...f, preferredCli: e.target.value })}>
        ${(list.length ? list : [{ id: 'claude', name: 'Claude Code' }]).map(
          (c) => html`<option key=${c.id} value=${c.id}>${c.name ?? c.label ?? c.id}</option>`
        )}
      </select>
    </div>
    <div class="pg-actions">
      <button class="btn primary small">Create</button
      ><button type="button" class="btn small" onClick=${onDone}>Cancel</button><span class="meta">${msg}</span>
    </div>
  </form>`;
}

/** Agents: the list in its own column (search, new agent, backup), one agent's page beside it. */
export function AgentsPage({ id, tab }) {
  const [list, , reload, raw] = useAgents();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const shown = list.filter((a) =>
    `${a.name} ${a.role ?? ''} ${a.preferredCli ?? ''}`.toLowerCase().includes(q.toLowerCase())
  );
  const cur = id ?? list[0]?.id;
  return html`<div class="pg-two">
    <${SideNav}
      label="Agents"
      title="Agents"
      action=${html`<button class="btn small primary" onClick=${() => setAdding(true)}>New agent</button>`}
    >
      <input
        class="pg-nav-search"
        type="search"
        placeholder="Name, role, CLI"
        aria-label="Find an agent"
        value=${q}
        onInput=${(e) => setQ(e.target.value)}
      />
      <ul class="pg-nav-list">
        ${shown.map(
          (a) =>
            html`<li key=${a.id}>
              <a
                class=${!adding && a.id === cur ? 'on' : ''}
                aria-current=${!adding && a.id === cur ? 'page' : undefined}
                href=${`${BASE}agents/${enc(a.id)}`}
                onClick=${(e) => {
                  setAdding(false);
                  link(`/agents/${enc(a.id)}`)(e);
                }}
              >
                <img class="av" src=${agentAvatar(a)} alt="" width="32" height="32" />
                <span class="grow"
                  ><span class="name">${a.name}</span
                  ><span class="sub">${a.role ? `${a.role} · ` : ''}${a.preferredCli}</span></span
                >
              </a>
            </li>`
        )}
      </ul>
      <span class="pg-nav-fill"></span>
      <${Backup} />
    <//>
    <main class="pg-main">
      ${raw === null
        ? loading(raw)
        : adding || !list.length
          ? html`<${NewAgent}
              onDone=${() => {
                setAdding(false);
                reload();
              }}
            />`
          : cur && html`<${AgentDetail} key=${cur} id=${cur} initialTab=${tab} onChanged=${reload} />`}
    </main>
  </div>`;
}

const AGENT_TABS = ['Profile', 'Appearance', 'Personality', 'Memory', 'Skills', 'Sessions', 'Goals', 'Usage'];

function AgentProfile({ a, onSaved }) {
  return html`<dl class="facts">
      <dt>Role</dt>
      <dd>${a.role || '—'}</dd>
      <dt>Coding agent</dt>
      <dd>${a.preferredCli}${a.preferredModel ? ` · ${a.preferredModel}` : ''}</dd>
      <dt>Computer</dt>
      <dd>${!a.host || a.host === 'local' ? 'This computer' : a.host}</dd>
      <dt>Tier</dt>
      <dd>${a.tier || '—'}</dd>
    </dl>
    <${RolePack} a=${a} onSaved=${onSaved} />
    <${AssistantSwitch} a=${a} onSaved=${onSaved} />`;
}

/** Personal assistant: what the agent may read beyond its own workspace. The user's grant, off by default. */
function AssistantSwitch({ a, onSaved }) {
  const [endpoints] = useApi('api/model-endpoints');
  const [msg, setMsg] = useState('');
  const freeWorker = Array.isArray(endpoints) && isFreeTierAgent(a, endpoints);
  const set = async (assistant) => {
    const r = await api(`api/agents/${enc(a.id)}`, { method: 'PATCH', body: { permissions: { assistant } } });
    setMsg(r.ok ? 'Saved.' : errorText(r, 'Not saved.'));
    onSaved();
  };
  return html`<section class="pg-box">
    <h2>Personal assistant</h2>
    <label class="pg-switch">
      <input
        type="checkbox"
        checked=${!!a.permissions?.assistant}
        disabled=${freeWorker}
        onChange=${(e) => set(e.target.checked)}
      />
      <span class="grow"
        >Reads across workspaces and sets reminders<span class="meta block"
          >${freeWorker
            ? 'Free-tier agents are workers only and cannot be a Personal assistant.'
            : 'Sees chat, direct messages with agents, and tasks of every workspace except those with sensitive data. It cannot write in other workspaces. Reminders arrive in its direct message with you.'}</span
        ></span
      >
    </label>
    <p class="meta" role="status">${msg}</p>
  </section>`;
}

/** The role pack of an agent: which one, what it covers, and giving it another. Only ever adds. */
function RolePack({ a, onSaved }) {
  const cat = useRoles();
  const [pick, setPick] = useState(null);
  const [msg, setMsg] = useState('');
  const cur = pick ?? a.roleId ?? '';
  const role = cat.roles.find((r) => r.id === cur);
  const apply = async () => {
    const r = await api(`api/agents/${enc(a.id)}/role`, { method: 'POST', body: { roleId: cur } });
    if (!r.ok) return setMsg(errorText(r, 'Not applied.'));
    const { skills, soul, kept } = r.json.data;
    setMsg(
      `Added ${skills.length} skills${soul ? ' and a personality' : ''}.` +
        (kept.length ? ` Kept ${kept.length} skills already here.` : '') +
        (soul ? '' : ' Kept the personality.') +
        ' New sessions use it.'
    );
    setPick(null);
    onSaved();
  };
  return html`<section class="pg-box">
    <h2>Starter role</h2>
    <p class="meta">A role brings a personality and skills. Applying one adds what is missing and replaces nothing.</p>
    <div class="field">
      <label for="ag-role">Role</label>
      <select id="ag-role" value=${cur} onChange=${(e) => setPick(e.target.value)}>
        <option value="">None</option>
        <${RoleOptions} cat=${cat} />
      </select>
    </div>
    ${role &&
    html`<dl class="facts">
      <dt>Does</dt>
      <dd>${role.does}</dd>
      <dt>Needs</dt>
      <dd>${role.needs}</dd>
      <dt>Produces</dt>
      <dd>${role.produces}</dd>
      <dt>Done means</dt>
      <dd>${role.done}</dd>
      <dt>Skills</dt>
      <dd>${role.skills.join(', ')}</dd>
    </dl>`}
    <div class="pg-actions">
      <button class="btn primary small" disabled=${!cur} onClick=${apply}>Apply role</button>
      <span class="meta" role="status">${msg}</span>
    </div>
  </section>`;
}

/** The agent's coding agents in order, each with what its plan has left. */
function CliChain({ a }) {
  const [usage] = useApi('api/agents/usage');
  const u = Array.isArray(usage) ? usage : [];
  return html`<section class="pg-box">
    <h2>Coding agents, in order</h2>
    <p class="meta">When one runs low on quota, new work moves to the next.</p>
    <ol class="pg-chain-list">
      ${(a.cliChain ?? [{ cli: a.preferredCli }]).map((c, i) => {
        const r = u.find((x) => x.source === c.cli || x.source.startsWith(c.cli + ':'));
        const pct = r?.remainingPct === undefined ? null : Math.round(r.remainingPct);
        return html`<li key=${i} class="pg-chain">
          <span class="pg-chain-n">${i + 1}</span>
          <span class="grow mono">${c.cli}${c.model ? ` · ${c.model}` : ''}</span>
          <span class=${'pg-left' + (pct === null ? ' none' : pct < 20 ? ' low' : '')}
            >${pct === null ? 'no reading' : `${pct}% left`}</span
          >
        </li>`;
      })}
    </ol>
  </section>`;
}

const OFFICES = Array.from({ length: 10 }, (_, i) => `office-${String(i + 1).padStart(2, '0')}`);
/** The office photo a meeting tile uses: the chosen one, else one picked from the id (as meeting.js does). */
const officeOf = (a) =>
  a.background ?? OFFICES[[...a.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0) % OFFICES.length];
const styleLabel = (s) => s.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

function AgentAppearance({ a, onSaved }) {
  const [type, setType] = useState(() => (a.avatar?.startsWith('character:') ? 'character' : 'dicebear'));
  const reduced = useReducedMotion();
  const quality = reduced ? 'avatar' : appearance().characterQuality;
  return html` <fieldset class="bare pg-avatar-kind">
      <legend>Avatar type</legend>
      ${[
        ['dicebear', 'DiceBear'],
        ['character', 'Character'],
      ].map(
        ([value, label]) =>
          html` <label class="radio" key=${value}>
            <input type="radio" name="avatar-type" checked=${type === value} onChange=${() => setType(value)} />
            ${label}
          </label>`
      )}
    </fieldset>
    ${type === 'character'
      ? html`<${CharacterEditor} agent=${a} quality=${quality} onSaved=${onSaved} />`
      : html`<${DiceBearAppearance} a=${a} onSaved=${onSaved} />`}`;
}

function DiceBearAppearance({ a, onSaved }) {
  const [pick, setPick] = useState(null);
  const [more, setMore] = useState(0);
  const [msg, setMsg] = useState('');
  const [style, ...seed] = (a.avatar || '').split(':');
  const style0 = AVATAR_STYLES.includes(style) ? style : AVATAR_STYLES[0];
  const seed0 = AVATAR_STYLES.includes(style) && seed.length ? seed.join(':') : a.name;
  const cur = pick ?? { style: style0, seed: seed0, bg: officeOf(a) };
  const set = (p) => setPick({ ...cur, ...p });
  const seeds = [seed0, a.name, a.id, ...Array.from({ length: 3 + more * 6 }, (_, i) => a.name + (i + 1))].filter(
    (x, i, all) => all.indexOf(x) === i
  );
  const save = async () => {
    const r = await api(`api/agents/${enc(a.id)}`, {
      method: 'PATCH',
      body: { avatar: `${cur.style}:${cur.seed}`, background: cur.bg },
    });
    setMsg(r.ok ? 'Saved.' : errorText(r, 'Not saved.'));
    if (r.ok) {
      setPick(null);
      onSaved();
    }
  };
  const pickBtn = (on, onClick, img, label, aria) =>
    html`<button
      type="button"
      role="radio"
      aria-checked=${on}
      aria-label=${aria}
      class=${'pick' + (on ? ' on' : '')}
      onClick=${onClick}
    >
      ${img}${label && html`<span>${label}</span>`}
    </button>`;
  return html`<div class="pg-detail">
    <div class="pg-tab-body pg-look">
      <fieldset class="bare">
        <legend>Avatar style</legend>
        <div class="pick-grid" role="radiogroup" aria-label="Avatar style">
          ${AVATAR_STYLES.map((st) =>
            pickBtn(
              st === cur.style,
              () => set({ style: st }),
              html`<img src=${avatarUrl(st, cur.seed)} alt="" width="56" height="56" />`,
              styleLabel(st)
            )
          )}
        </div>
      </fieldset>
      <fieldset class="bare">
        <legend>Pick a face</legend>
        <div class="pick-row" role="radiogroup" aria-label="Face">
          ${seeds.map((sd, i) =>
            pickBtn(
              sd === cur.seed,
              () => set({ seed: sd }),
              html`<img src=${avatarUrl(cur.style, sd)} alt="" width="56" height="56" />`,
              '',
              'Face ' + (i + 1)
            )
          )}
          <button type="button" class="btn" onClick=${() => setMore(more + 1)}>More faces</button>
        </div>
      </fieldset>
      <fieldset class="bare">
        <legend>Meeting background</legend>
        <div class="pick-grid bgs" role="radiogroup" aria-label="Meeting background">
          ${OFFICES.map((bg) =>
            pickBtn(
              bg === cur.bg,
              () => set({ bg }),
              html`<img src=${`${BASE}backgrounds/${bg}.webp`} alt="" loading="lazy" />`,
              '',
              'Office ' + bg.slice(-2)
            )
          )}
        </div>
      </fieldset>
    </div>
    <aside class="pg-detail-side pg-box" aria-label="Preview">
      <h2>Preview in a meeting</h2>
      <div
        class="pg-preview"
        style=${{
          backgroundImage: tileBackground(`${BASE}backgrounds/${cur.bg}.webp`),
        }}
      >
        <span role="img" aria-label=${`${a.name}'s avatar`}
          ><${AnimatedAvatar} src=${avatarUrl(cur.style, cur.seed)} mood="working" size=${110}
        /></span>
        <span class="pg-preview-name">${a.name} · Working</span>
      </div>
      <p class="meta">The photo is dimmed so the name and status stay readable.</p>
      <div class="pg-actions">
        <button class="btn primary" disabled=${!pick && !a.avatar?.startsWith('character:')} onClick=${save}>
          Save
        </button>
        <button class="btn" disabled=${!pick} onClick=${() => setPick(null)}>Undo changes</button>
        ${msg && html`<span class="meta" role="status">${msg}</span>`}
      </div>
    </aside>
  </div>`;
}

function AgentPersonality({ a }) {
  const [v] = useApi(`api/agents/${enc(a.id)}/soul`, [a.id]);
  const [text, setText] = useState(null);
  const [msg, setMsg] = useState('');
  if (!v || v.error) return loading(v) || failed(v);
  const cur = text ?? (typeof v === 'string' ? v : (v.text ?? ''));
  const save = async () => {
    const r = await api(`api/agents/${enc(a.id)}/soul`, { method: 'PUT', body: { text: cur } });
    setMsg(r.ok ? 'Saved.' : errorText(r, 'Not saved.'));
  };
  return html`<div class="pg-box">
    <p class="meta">How ${a.name} talks and works. Read at the start of every session.</p>
    <textarea rows="12" aria-label="Personality" value=${cur} onInput=${(e) => setText(e.target.value)}></textarea>
    <div class="pg-actions">
      <button class="btn primary small" onClick=${save}>Save</button><span class="meta">${msg}</span>
    </div>
  </div>`;
}

function AgentMemory({ a }) {
  const [v, reload] = useApi(`api/agents/${enc(a.id)}/memory?target=memory`, [a.id]);
  if (!v || v.error) return loading(v) || failed(v);
  const remove = (e) =>
    confirm('Remove this memory?') &&
    api(`api/agents/${enc(a.id)}/memory`, {
      method: 'POST',
      body: { target: 'memory', op: 'remove', match: e.text },
    }).then(reload);
  return html`<div>
    <p class="meta">${v.used} of ${v.cap} characters</p>
    <span class="pg-meter wide" aria-hidden="true"
      ><span style=${{ width: Math.min(100, (v.used / v.cap) * 100) + '%' }}></span
    ></span>
    ${v.entries.length
      ? html`<ul class="list">
          ${v.entries.map(
            (e, i) =>
              html`<li key=${i} class="row">
                <span class="grow"
                  ><span>${e.text}</span>${e.provenance &&
                  html`<span class="meta block"
                    >${typeof e.provenance === 'string'
                      ? e.provenance
                      : [e.provenance.writer, e.provenance.at && ago(e.provenance.at)]
                          .filter(Boolean)
                          .join(' · ')}</span
                  >`}</span
                >
                <button class="btn small" onClick=${() => remove(e)}>Remove</button>
              </li>`
          )}
        </ul>`
      : html`<p class="hint">${a.name} remembers nothing yet.</p>`}
  </div>`;
}

function AgentSessions({ a }) {
  const [v] = useApi(`api/agents/${enc(a.id)}`, [a.id]);
  if (!v || v.error) return loading(v) || failed(v);
  const list = v.sessions ?? [];
  return list.length
    ? html`<ul class="list">
        ${list.map(
          (s) =>
            html`<li key=${s.sessionId} class="row">
              <span class=${'dot ' + (s.live ? 'ok' : '')} aria-hidden="true"></span>
              <span class="grow"
                ><span class="name">${s.sessionName || s.sessionId}</span
                ><span class="meta block"
                  >${s.caseName || ''}${s.startedAt ? ` · ${ago(s.startedAt)}` : ''}${s.goal
                    ? ` · goal: ${s.goal}`
                    : ''}</span
                ></span
              >
              ${s.live &&
              html`<a class="btn small" href=${BASE + 'session/' + enc(s.sessionId)} target="_blank" rel="noopener"
                >Terminal</a
              >`}
            </li>`
        )}
      </ul>`
    : html`<p class="hint">No sessions yet.</p>`;
}

function AgentGoals({ a }) {
  const [wss] = useApi('api/workspaces');
  const [goal, setGoal] = useState('');
  const [finish, setFinish] = useState('');
  const [ws, setWs] = useState('');
  const [msg, setMsg] = useState('');
  const start = async (withGoal) => {
    const body = {
      ...(ws ? { caseName: ws } : {}),
      ...(withGoal ? { goal: goal.trim(), ...(finish.trim() ? { finishLine: finish.trim() } : {}) } : {}),
    };
    const r = await api(`api/agents/${enc(a.id)}/sessions`, { method: 'POST', body });
    setMsg(
      r.ok
        ? withGoal
          ? 'Started. It works until the finish line or the deadline.'
          : 'Session started.'
        : errorText(r, 'Did not start.')
    );
  };
  return html`<div class="pg-box">
    <div class="field">
      <label for="g-ws">Workspace</label>
      <select id="g-ws" value=${ws} onChange=${(e) => setWs(e.target.value)}>
        <option value="">Its default</option>
        ${(Array.isArray(wss) ? wss : []).map((w) => html`<option key=${w.id} value=${w.caseName}>${w.name}</option>`)}
      </select>
    </div>
    <div class="field">
      <label for="g-goal">Goal</label
      ><textarea id="g-goal" rows="4" value=${goal} onInput=${(e) => setGoal(e.target.value)}></textarea>
    </div>
    <div class="field">
      <label for="g-fin">Finish line (optional)</label
      ><input id="g-fin" value=${finish} onInput=${(e) => setFinish(e.target.value)} />
    </div>
    <div class="pg-actions">
      <button class="btn primary small" disabled=${!goal.trim()} onClick=${() => start(true)}>Give the goal</button>
      <button class="btn small" onClick=${() => start(false)}>Start a session without a goal</button>
      <span class="meta">${msg}</span>
    </div>
  </div>`;
}

function AgentUsage({ a }) {
  const [v] = useApi(`api/agents/${enc(a.id)}/insights`, [a.id]);
  if (!v || v.error) return loading(v) || failed(v);
  return html`<dl class="facts">
    <dt>Sessions</dt>
    <dd>${v.sessions.total} (${v.sessions.live} live)</dd>
    <dt>Tokens</dt>
    <dd>${v.inputTokens.toLocaleString()} in · ${v.outputTokens.toLocaleString()} out</dd>
    <dt>Cost</dt>
    <dd>$${(v.totalCost ?? 0).toFixed(2)}</dd>
    <dt>Tasks given</dt>
    <dd>${v.tasks.given} · done ${v.tasks.done} · failed ${v.tasks.failed}</dd>
    <dt>Skills</dt>
    <dd>${v.skills.active} active · ${v.skills.draft} waiting</dd>
    <dt>Reviews</dt>
    <dd>${v.reviews.total}${v.reviews.lastAt ? ` · last ${ago(v.reviews.lastAt)}` : ''}</dd>
  </dl>`;
}

/** Where this agent works: "Lead of Shop · Member of Docs". */
function AgentRoles({ a }) {
  const [wss] = useApi('api/workspaces');
  const mine = (Array.isArray(wss) ? wss : []).filter((w) => w.agents.includes(a.id));
  if (!mine.length) return html`<p class="meta">In no workspace yet.</p>`;
  return html`<p class="pg-roles">
    ${mine.map(
      (w) =>
        html`<a key=${w.id} class="pg-role" href=${`${BASE}w/${enc(w.id)}`} onClick=${link(`/w/${enc(w.id)}`)}
          >${w.lead === a.id ? 'Lead of ' : 'In '}<strong>${w.name}</strong></a
        >`
    )}
  </p>`;
}

/** One agent: header (face, name, role, where it works, Give a goal, Start session), tabs, and a side column. */
function AgentDetail({ id, initialTab, onChanged }) {
  const [a, reload] = useApi(`api/agents/${enc(id)}`, [id]);
  const [tab, setTab] = useState(initialTab ?? 'Profile');
  const [msg, setMsg] = useState('');
  if (!a || a.error) return html`${loading(a)}${failed(a)}`;
  const Body = {
    Profile: AgentProfile,
    Personality: AgentPersonality,
    Memory: AgentMemory,
    Skills: SkillList,
    Sessions: AgentSessions,
    Goals: AgentGoals,
    Usage: AgentUsage,
  }[tab];
  const start = async () => {
    const r = await api(`api/agents/${enc(a.id)}/sessions`, { method: 'POST', body: {} });
    if (r.ok) navigate('/sessions');
    else setMsg(errorText(r, 'Did not start.'));
  };
  return html`<div class="pg-agent-head">
      <button
        class="pg-av-edit"
        onClick=${() => setTab('Appearance')}
        aria-label=${`Change ${a.name}'s avatar and background`}
      >
        <img class="av" src=${agentAvatar(a)} alt="" width="64" height="64" /><span aria-hidden="true">✎</span>
      </button>
      <div class="grow">
        <h2>${a.name}</h2>
        ${a.role && html`<p class="lead">${a.role}</p>`}
        <${AgentRoles} a=${a} />
      </div>
      <button class="btn" onClick=${() => setTab('Goals')}>Give a goal</button>
      <button class="btn primary" onClick=${start}>Start session</button>
    </div>
    ${msg && html`<p class="error" role="alert">${msg}</p>`}
    <${Tabs} tabs=${AGENT_TABS} tab=${tab} setTab=${setTab} label=${a.name} />
    ${tab === 'Appearance'
      ? html`<${AgentAppearance}
          a=${a}
          onSaved=${() => {
            reload();
            onChanged();
          }}
        />`
      : html`<div class="pg-detail">
          <div class="pg-tab-body"><${Body} a=${a} agentId=${a.id} onSaved=${reload} /></div>
          <aside class="pg-detail-side"><${CliChain} a=${a} /></aside>
        </div>`}`;
}

// ------------------------------------------------------------------------------------------- Skills

/** Every skill of every agent (own + shared, shared ones once), with the agent it belongs to. */
function useAllSkills(agents) {
  const [all, setAll] = useState(null);
  const load = () =>
    Promise.all(
      agents.map((a) =>
        api(`api/agents/${enc(a.id)}/skills`).then((r) => (data(r) ?? []).map((s) => ({ ...s, agent: a })))
      )
    ).then((lists) => {
      const seen = new Set();
      setAll(lists.flat().filter((s) => (s.shared ? !seen.has(s.name) && seen.add(s.name) : true)));
    });
  useEffect(() => {
    if (agents.length) load();
  }, [agents.length]);
  return [all, load];
}

function skillActions(s, reload) {
  const state = (body) =>
    api(`api/agents/${enc(s.agent.id)}/skills/${enc(s.name)}/state`, { method: 'POST', body }).then(reload);
  const revert = async () => {
    const h = data(await api(`api/agents/${enc(s.agent.id)}/skills/${enc(s.name)}/history`)) ?? [];
    const prev = h.find((x) => x.version < s.version);
    if (!prev) return alert('There is no earlier version.');
    if (confirm(`Go back to version ${prev.version}?`))
      api(`api/agents/${enc(s.agent.id)}/skills/${enc(s.name)}/revert`, {
        method: 'POST',
        body: { version: prev.version },
      }).then(reload);
  };
  return { state, revert };
}

function SkillView({ s, onClose }) {
  const [v] = useApi(`api/agents/${enc(s.agent.id)}/skills/${enc(s.name)}`, [s.name]);
  return html`<div class="pg-box">
    <div class="pg-actions">
      <strong class="grow">${s.name}</strong><button class="btn small" onClick=${onClose}>Close</button>
    </div>
    ${loading(v)}${failed(v)}
    ${v &&
    !v.error &&
    html`<pre class="pg-pre">${v.body}</pre>
      ${(v.files ?? []).map((f) => html`<${SkillFile} key=${f} s=${s} file=${f} />`)}`}
  </div>`;
}

function SkillList({ a }) {
  const [list, reload] = useApi(`api/agents/${enc(a.id)}/skills`, [a.id]);
  if (!list || list.error) return loading(list) || failed(list);
  return html`<${SkillTable} skills=${list.map((s) => ({ ...s, agent: a }))} reload=${reload} />`;
}

/** One support file of a skill, so a script can be read before it is approved. */
function SkillFile({ s, file }) {
  const [v] = useApi(`api/agents/${enc(s.agent.id)}/skills/${enc(s.name)}/file?file=${enc(file)}`, [s.name, file]);
  return html`<details>
    <summary class="mono">${file}</summary>
    ${loading(v)}${failed(v)} ${v && !v.error && html`<pre class="pg-pre">${v.content}</pre>`}
  </details>`;
}

/** A skill that waits for the user's OK: what it says, why the scan held it, and the three answers. */
function WaitingCard({ s, reload }) {
  const [edit, setEdit] = useState(null); // { description, body } while editing
  const [v] = useApi(`api/agents/${enc(s.agent.id)}/skills/${enc(s.name)}`, [s.name]);
  const { state } = skillActions(s, reload);
  const saveEdit = async () => {
    const r = await api(`api/agents/${enc(s.agent.id)}/skills/${enc(s.name)}`, { method: 'PATCH', body: edit });
    if (r.ok) {
      setEdit(null);
      reload();
    } else alert(errorText(r, 'Not saved.'));
  };
  return html`<li class="pg-card">
    <div class="pg-card-head">
      <strong>${s.name}</strong><span class="meta">${s.shared ? 'shared' : s.agent.name} · v${s.version}</span>
      <span class=${'badge ' + (s.blocked ? 'state-failed' : 'state-done')}
        >${s.blocked ? 'Scan: held' : 'Scan: clean'}</span
      >
    </div>
    <p class="meta">${s.description}</p>
    ${s.blocked && html`<p class="pg-note">${s.blocked}</p>`}
    ${edit
      ? html`<div class="field">
            <label>Description</label
            ><input value=${edit.description} onInput=${(e) => setEdit({ ...edit, description: e.target.value })} />
          </div>
          <div class="field">
            <label>Skill</label
            ><textarea
              rows="12"
              value=${edit.body}
              onInput=${(e) => setEdit({ ...edit, body: e.target.value })}
            ></textarea>
          </div>
          <div class="pg-actions">
            <button class="btn small primary" onClick=${saveEdit}>Save changes</button
            ><button class="btn small" onClick=${() => setEdit(null)}>Cancel</button>
          </div>`
      : v &&
        !v.error &&
        html`<details>
            <summary>Read it</summary>
            <pre class="pg-pre">${v.body}</pre>
          </details>
          ${(v.files ?? []).map((f) => html`<${SkillFile} key=${f} s=${s} file=${f} />`)}`}
    ${!edit &&
    html`<div class="pg-actions">
      <button class="btn small primary" onClick=${() => state({ status: 'active' })}>Approve</button>
      <button
        class="btn small"
        disabled=${!v || v.error}
        onClick=${() => setEdit({ description: s.description, body: v.body })}
      >
        Edit
      </button>
      <button class="btn small" onClick=${() => state({ status: 'archived' })}>Reject</button>
    </div>`}
  </li>`;
}

function SkillTable({ skills, reload, uses = {} }) {
  const [open, setOpen] = useState(null);
  if (!skills.length) return html`<p class="hint">No skills here.</p>`;
  return html`${open && html`<${SkillView} s=${open} onClose=${() => setOpen(null)} />`}
    <table class="pg-table">
      <thead>
        <tr>
          <th>Skill</th>
          <th>Agent</th>
          <th>Used</th>
          <th>Version</th>
          <th><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        ${skills.map((s) => {
          const { state, revert } = skillActions(s, reload);
          return html`<tr key=${s.agent.id + s.name}>
            <td>
              <button class="linkish" onClick=${() => setOpen(s)}>${s.name}</button>
              ${s.pinned && html` <span class="tag pin">pinned</span>`}
              ${s.status !== 'active' && html` <span class="tag">${s.status === 'draft' ? 'waiting' : s.status}</span>`}
              <span class="meta block">${s.description}</span>
            </td>
            <td>${s.shared ? 'shared' : s.agent.name}</td>
            <td>${uses[s.name] ?? 0} times</td>
            <td>v${s.version}</td>
            <td class="pg-actions">
              ${s.status === 'draft' &&
              html`<button class="btn small primary" onClick=${() => state({ status: 'active' })}>Approve</button>`}
              <button class="btn small" onClick=${() => state({ pinned: !s.pinned })}>
                ${s.pinned ? 'Unpin' : 'Pin'}
              </button>
              ${s.version > 1 && html`<button class="btn small" onClick=${revert}>Revert</button>`}
              ${s.status !== 'archived'
                ? html`<button class="btn small" onClick=${() => state({ status: 'archived' })}>
                    ${s.status === 'draft' ? 'Reject' : 'Archive'}
                  </button>`
                : html`<button class="btn small" onClick=${() => state({ status: 'active' })}>Restore</button>`}
            </td>
          </tr>`;
        })}
      </tbody>
    </table>`;
}

const SKILL_FILTERS = {
  All: (s) => s.status !== 'archived',
  'Waiting for OK': (s) => s.status === 'draft',
  Active: (s) => s.status === 'active',
  Pinned: (s) => s.pinned,
  Archived: (s) => s.status === 'archived',
};

function TeachSkill({ agents, onDone, onClose }) {
  const [agent, setAgent] = useState('');
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const go = async () => {
    const r = await api(`api/agents/${enc(agent || agents[0]?.id)}/learn`, { method: 'POST', body: { text } });
    setMsg(
      r.ok ? 'Learning in the background. The skill shows up under "Waiting for OK".' : errorText(r, 'Did not start.')
    );
    if (r.ok) {
      setText('');
      setTimeout(onDone, 4000);
    }
  };
  return html`<section class="pg-box" aria-label="Teach a skill">
    <h2>Teach a skill</h2>
    <div class="field">
      <label for="ts-a">Agent</label>
      <select id="ts-a" value=${agent} onChange=${(e) => setAgent(e.target.value)}>
        ${agents.map((a) => html`<option key=${a.id} value=${a.id}>${a.name}</option>`)}
      </select>
    </div>
    <div class="field">
      <label for="ts-t">How to do it</label
      ><textarea id="ts-t" rows="5" value=${text} onInput=${(e) => setText(e.target.value)}></textarea>
    </div>
    <div class="pg-actions">
      <button class="btn primary small" disabled=${!text.trim()} onClick=${go}>Teach</button
      ><button class="btn small" onClick=${onClose}>Close</button><span class="meta">${msg}</span>
    </div>
  </section>`;
}

export function SkillsPage() {
  const [agents] = useAgents();
  const [all, reload] = useAllSkills(agents);
  const [filter, setFilter] = useState('All');
  const [teach, setTeach] = useState(false);
  const [uses, setUses] = useState({});
  useEffect(() => {
    if (!agents.length) return;
    Promise.all(agents.map((a) => api(`api/agents/${enc(a.id)}/insights`).then(data))).then((all) => {
      const out = {};
      for (const v of all) for (const u of v?.skills?.uses ?? []) out[u.name] = (out[u.name] ?? 0) + u.count;
      setUses(out);
    });
  }, [agents.length]);
  const skills = all ?? [];
  const waiting = skills.filter((s) => s.status === 'draft');
  // "All" shows the waiting ones as cards above, so its library leaves them out.
  const library = skills.filter(SKILL_FILTERS[filter]).filter((s) => filter !== 'All' || s.status !== 'draft');
  const showWaiting = filter === 'All' || filter === 'Waiting for OK';
  return html`<main class="page wide">
    <${PageHead}
      title="Skills"
      lead="Procedures agents reuse. New ones an agent learns stay off until you approve them."
    >
      <button class="btn" aria-expanded=${teach} onClick=${() => setTeach(!teach)}>Teach a skill (/learn)</button>
    <//>
    ${teach && html`<${TeachSkill} agents=${agents} onDone=${reload} onClose=${() => setTeach(false)} />`}
    <div class="pg-chips" role="group" aria-label="Skill filter" hidden=${all !== null && !skills.length}>
      ${Object.entries(SKILL_FILTERS).map(
        ([k, test]) =>
          html`<button
            key=${k}
            class=${k === filter ? 'on' : ''}
            aria-pressed=${k === filter}
            onClick=${() => setFilter(k)}
          >
            ${k} <span class="n">${skills.filter(test).length}</span>
          </button>`
      )}
    </div>
    ${all === null
      ? html`<p class="hint">Loading…</p>`
      : !skills.length
        ? html`<${Empty}
            title="No skills yet"
            action=${!teach && html`<button class="btn primary" onClick=${() => setTeach(true)}>Teach a skill</button>`}
          >
            An agent writes a skill when it works out how to do something, and asks your OK before using it. You can
            also teach one yourself.
          <//>`
        : html`${showWaiting &&
          html`<section class="pg-sec" aria-labelledby="sk-wait">
            <h2 id="sk-wait">Waiting for your OK</h2>
            ${waiting.length
              ? html`<ul class="pg-cards grid">
                  ${waiting.map((s) => html`<${WaitingCard} key=${s.agent.id + s.name} s=${s} reload=${reload} />`)}
                </ul>`
              : html`<p class="pg-none">Nothing waits for your OK.</p>`}
          </section>`}
          ${filter !== 'Waiting for OK' &&
          html`<section class="pg-sec" aria-labelledby="sk-lib">
            <h2 id="sk-lib">Library</h2>
            <${SkillTable} skills=${library} reload=${reload} uses=${uses} />
          </section>`}`}
  </main>`;
}

// ------------------------------------------------------------------------------------------- Learning

/** One agent's knowledge graph: skills and memories on a circle, related / shared-keyword lines. */
function Graph({ agent }) {
  const [g] = useApi(`api/agents/${enc(agent.id)}/graph`, [agent.id]);
  if (!g || g.error) return loading(g) || failed(g);
  if (!g.nodes.length)
    return html`<${Empty} title=${`${agent.name} has learned nothing yet`}>
      Skills and memories appear here once ${agent.name} finishes a session and writes them down.
    <//>`;
  const R = 150;
  const pos = new Map(
    g.nodes.map((n, i) => [
      n.id,
      [200 + R * Math.cos((i / g.nodes.length) * 2 * Math.PI), 180 + R * Math.sin((i / g.nodes.length) * 2 * Math.PI)],
    ])
  );
  return html`<svg class="pg-graph" viewBox="0 0 400 360" role="img" aria-label=${`Knowledge of ${agent.name}`}>
    ${g.edges.map((e, i) => {
      const [a, b] = [pos.get(e.from), pos.get(e.to)];
      return (
        a &&
        b &&
        html`<line key=${i} x1=${a[0]} y1=${a[1]} x2=${b[0]} y2=${b[1]} class=${e.kind === 'keywords' ? 'kw' : ''}
          ><title>${e.shared?.join(', ') ?? e.kind}</title></line
        >`
      );
    })}
    ${g.nodes.map((n) => {
      const [x, y] = pos.get(n.id);
      return html`<g key=${n.id}>
        <circle cx=${x} cy=${y} r="7" class=${n.kind}><title>${n.label}</title></circle>
        <text x=${x} y=${y + 20} text-anchor="middle">${n.label.slice(0, 18)}</text>
      </g>`;
    })}
  </svg>`;
}

export function LearningPage() {
  const [agents, byId] = useAgents();
  const [pick, setPick] = useState('');
  const [period, setPeriod] = useState(7);
  const [learned] = useApi('api/agents/learned?limit=200');
  const agent = byId.get(pick) ?? agents[0];
  const since = period ? Date.now() - period * 86_400_000 : 0;
  const shown = (Array.isArray(learned) ? learned : []).filter((e) => e.at >= since);
  return html`<div class="pg-two">
    <main class="pg-main">
      <${PageHead}
        title="Learning graph"
        lead="What one agent knows: its skills and memories. Lines join related ones; dashed lines share words."
      >
        <div class="pg-filters">
          <div class="field inline">
            <label for="lg-a">Agent</label>
            <select id="lg-a" value=${agent?.id ?? ''} onChange=${(e) => setPick(e.target.value)}>
              ${agents.map((a) => html`<option key=${a.id} value=${a.id}>${a.name}</option>`)}
            </select>
          </div>
        </div>
      <//>
      <section class="pg-graph-box" aria-label=${`Knowledge of ${agent?.name ?? 'the agent'}`}>
        ${agent && html`<${Graph} agent=${agent} />`}
        <p class="meta pg-legend">● skill · ○ memory · dashed line: shared words</p>
      </section>
    </main>
    <aside class="pg-side" aria-labelledby="lg-feed">
      <div class="pg-sec-head">
        <h2 id="lg-feed" class="grow">What agents learned</h2>
        <label class="sr-only" for="lg-p">Period</label>
        <select id="lg-p" class="pg-select-sm" value=${period} onChange=${(e) => setPeriod(Number(e.target.value))}>
          <option value="1">Today</option>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="0">All time</option>
        </select>
      </div>
      ${loading(learned)}
      ${Array.isArray(learned) &&
      (shown.length
        ? html`<ul class="pg-feed-cards">
            ${shown.map(
              (e, i) =>
                html`<li key=${i}>
                  <span class="who">${who(byId, e.agentId)} · ${e.status === 'draft' ? 'skill waiting' : 'skill'}</span>
                  <span>${e.name} v${e.version}</span>
                  <span class="meta">${ago(e.at)}${e.blocked ? ` · ${e.blocked}` : ''}</span>
                </li>`
            )}
          </ul>`
        : html`<p class="pg-none">Nothing learned in this period.</p>`)}
      <a href=${BASE + 'skills'} onClick=${link('/skills')}>Review waiting skills</a>
    </aside>
  </div>`;
}

// ------------------------------------------------------------------------------------------- Usage

/** The floor under which the router stops sending work to a source, and the sources benched now. */
function QuotaFloors({ usage }) {
  const [q, reload] = useApi('api/agents/quota');
  const [msg, setMsg] = useState('');
  if (!q || q.error) return loading(q) || failed(q);
  const put = (body) =>
    api('api/agents/quota', { method: 'PUT', body }).then((r) => {
      setMsg(r.ok ? 'Saved.' : errorText(r, 'Not saved.'));
      reload();
    });
  const setSource = (src, v) => {
    const sources = { ...q.sources };
    if (v === '') delete sources[src];
    else sources[src] = { minRemainingPct: Number(v) };
    put({ sources });
  };
  const benched = Object.entries(q.bench).filter(([, b]) => b.until > Date.now());
  return html`<section class="pg-box">
    <h2>Quota floor</h2>
    <p class="meta">Below this much left, work moves to the next coding agent in the chain.</p>
    <div class="field inline">
      <label for="qf-all">Every source</label>
      <input
        id="qf-all"
        type="number"
        min="0"
        max="100"
        value=${q.minRemainingPct}
        onChange=${(e) => put({ minRemainingPct: Number(e.target.value) })}
      />%
    </div>
    ${usage.map(
      (u) =>
        html`<div key=${u.source} class="field inline">
          <label for=${'qf-' + u.source}>${u.label}</label>
          <input
            id=${'qf-' + u.source}
            type="number"
            min="0"
            max="100"
            placeholder=${String(q.minRemainingPct)}
            value=${q.sources[u.source]?.minRemainingPct ?? ''}
            onChange=${(e) => setSource(u.source, e.target.value)}
          />%
        </div>`
    )}
    ${benched.length > 0 &&
    html`<h3>Benched now</h3>
      <ul class="list">
        ${benched.map(
          ([k, b]) =>
            html`<li key=${k} class="row">
              <span class="grow"
                >${k}<span class="meta block">until ${new Date(b.until).toLocaleString()} · ${b.reason}</span></span
              >
              <button class="btn small" onClick=${() => put({ unbench: [k] })}>Let it run</button>
            </li>`
        )}
      </ul>`}
    <span class="meta">${msg}</span>
  </section>`;
}

/** One coding agent's plan: what is left (large), a bar, when it resets. */
function LimitCard({ u }) {
  if (u.tier === 'local') {
    const up = u.remainingPct > 0;
    return html`<li class="pg-card pg-limit">
      <div class="pg-limit-top">
        <strong class="grow">${u.label}</strong
        ><span class=${'pg-state ' + (up ? 'up' : 'down')}>${up ? 'Running' : 'Not reachable'}</span>
      </div>
      <span class="meta">On this computer, no plan limit.${up ? '' : ` Start the model server to use it.`}</span>
    </li>`;
  }
  const pct = u.remainingPct === undefined ? null : Math.round(u.remainingPct);
  return html`<li class="pg-card pg-limit">
    <div class="pg-limit-top">
      <strong class="grow">${u.label}</strong><span class="pg-big">${pct === null ? '—' : `${pct}%`}</span>
    </div>
    <span class="pg-meter wide" aria-hidden="true"
      ><span style=${{ width: (pct ?? 0) + '%' }} class=${pct !== null && pct < 20 ? 'low' : ''}></span
    ></span>
    <span class="meta"
      >${pct === null ? 'No reading' : `${pct}% left`}${u.resetsAt
        ? ` · resets ${new Date(u.resetsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
        : ''}${u.note ? ` · ${u.note}` : ''}</span
    >
  </li>`;
}

export function UsagePage() {
  const [agents] = useAgents();
  const [usage, reload] = useApi('api/agents/usage');
  const [tasks] = useApi('api/tasks');
  const [tok, setTok] = useState(null);
  useEffect(() => {
    if (!agents.length) return;
    Promise.all(agents.map((a) => api(`api/agents/${enc(a.id)}/insights`).then((r) => [a, data(r)]))).then(setTok);
  }, [agents.length]);
  const refresh = () => api('api/agents/usage/refresh', { method: 'POST', body: {} }).then(reload);
  const max = Math.max(1, ...(tok ?? []).map(([, v]) => v?.weekTokens ?? 0));
  const reroutes = (Array.isArray(tasks) ? tasks : []).filter((t) => /reroute/i.test(t.reason ?? '')).slice(0, 15);
  return html`<main class="page wide">
    <${PageHead}
      title="Usage"
      lead="Plan limits per coding agent, tokens per agent. When one drops below its floor, new work moves to the next in the agent's chain."
    >
      <button class="btn" onClick=${refresh}>Read again</button>
    <//>
    <section class="pg-sec" aria-labelledby="us-lim">
      <h2 id="us-lim">Plan limits</h2>
      ${loading(usage)}${failed(usage)}
      ${Array.isArray(usage) &&
      (usage.length
        ? html`<ul class="pg-cards grid narrow">
            ${usage.map((u) => html`<${LimitCard} key=${u.source} u=${u} />`)}
          </ul>`
        : html`<p class="hint">No plan readings yet.</p>`)}
    </section>
    <div class="pg-cols">
      <section class="pg-sec" aria-labelledby="us-tok">
        <h2 id="us-tok">Tokens this week, by agent</h2>
        ${tok === null
          ? html`<p class="hint">Loading…</p>`
          : html`<div class="pg-box pg-bars">
              ${tok.map(([a, v]) => {
                const n = v ? v.inputTokens + v.outputTokens : 0;
                const w = v?.weekTokens ?? 0;
                return html`<div key=${a.id} class="pg-bar-row" title=${`${n.toLocaleString()} total since the start`}>
                  <span>${a.name}</span>
                  <span class="pg-meter wide" aria-hidden="true"
                    ><span style=${{ width: (w / max) * 100 + '%' }}></span
                  ></span>
                  <span class="meta">${w.toLocaleString()}</span>
                </div>`;
              })}
              <p class="meta">Claude sessions only: other coding agents keep no dated usage.</p>
            </div>`}
      </section>
      <section class="pg-sec" aria-labelledby="us-rr">
        <h2 id="us-rr">Recent reroutes</h2>
        ${reroutes.length
          ? html`<ul class="pg-feed-cards">
              ${reroutes.map(
                (t) =>
                  html`<li key=${t.id}>
                    <span>${t.title}</span><span class="meta">${t.reason} · ${ago(t.updatedAt)}</span>
                  </li>`
              )}
            </ul>`
          : html`<p class="pg-none">No work was moved to another coding agent.</p>`}
      </section>
    </div>
    <${QuotaFloors} usage=${Array.isArray(usage) ? usage : []} />
  </main>`;
}

// ------------------------------------------------------------------------------------------- Computers

/** Details of one member, opened from its card: what it reported, Wake-on-LAN, its job log. */
function MemberDetails({ m, reload }) {
  const [jobs, reloadJobs] = useApi(`api/hub/members/${enc(m.id)}/jobs`, [m.id]);
  const [mac, setMac] = useState(m.wakeMac ?? '');
  const [msg, setMsg] = useState('');
  const saveMac = () =>
    api(`api/hub/members/${enc(m.id)}`, { method: 'PATCH', body: { wakeMac: mac } }).then((r) => {
      setMsg(r.ok ? 'Saved.' : errorText(r, 'Not saved.'));
      if (r.ok) reload();
    });
  return html`<div class="pg-card-more">
    <dl class="facts">
      <dt>Folders</dt>
      <dd>${m.cases?.join(', ') || '—'}</dd>
      <dt>Version</dt>
      <dd>${m.version || '—'}</dd>
      <dt>Emergency stop</dt>
      <dd>${m.estop ? 'on' : 'off'}</dd>
    </dl>
    <div class="field inline">
      <label for=${'mac-' + m.id}>Wake address (MAC)</label>
      <input
        id=${'mac-' + m.id}
        placeholder="aa:bb:cc:dd:ee:ff"
        value=${mac}
        onInput=${(e) => setMac(e.target.value)}
      />
      <button class="btn small" onClick=${saveMac}>Save</button>
    </div>
    <p class="meta">Wake works when this computer and that one share a local network. ${msg}</p>
    <div class="pg-actions">
      <h3 class="grow">Log</h3>
      <button class="btn small" onClick=${reloadJobs}>Refresh</button>
    </div>
    ${loading(jobs)}${failed(jobs)}
    ${Array.isArray(jobs) &&
    (jobs.length
      ? html`<ul class="list">
          ${jobs.map(
            (j) =>
              html`<li key=${j.id} class="row">
                <span class="grow"
                  >${j.kind === 'start'
                    ? `Start ${j.agentName} (${j.cli})${j.caseName ? ` in ${j.caseName}` : ''}`
                    : 'Stop a session'}
                  <span class="meta block">${j.state}${j.reason ? ` · ${j.reason}` : ''}</span></span
                >
                <span class="meta">${ago(j.updatedAt)}</span>
              </li>`
          )}
        </ul>`
      : html`<p class="hint">No jobs since this hub started.</p>`)}
  </div>`;
}

/** One computer as a card: state dot, name, hub/member, its workspaces and coding agents, two actions. */
function ComputerCard({ name, role, online, state, workspaces, clis, children, more }) {
  return html`<li class="pg-card pg-pc">
    <div class="pg-card-head">
      <span class=${'dot ' + (online ? 'ok' : '')} aria-hidden="true"></span>
      <h2 class="grow">${name}</h2>
      <span class=${'tag ' + (role === 'hub' ? 'pin' : 'blue')}>${role}</span>
    </div>
    <span class="meta">${state}</span>
    <dl class="pg-pc-facts">
      <dt>Workspaces</dt>
      <dd>${workspaces.length ? workspaces.join(', ') : 'none'}</dd>
      <dt>Coding agents</dt>
      <dd class="pg-tags">${clis.length ? clis.map((c) => html`<span key=${c} class="tag">${c}</span>`) : '—'}</dd>
    </dl>
    <div class="pg-actions">${children}</div>
    ${more}
  </li>`;
}

function MemberCard({ m, wss, reload }) {
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState('');
  const wake = () =>
    api(`api/hub/members/${enc(m.id)}/wake`, { method: 'POST', body: {} }).then((r) =>
      setMsg(
        r.ok
          ? r.json.data.sent
            ? 'Wake packet sent. It shows online once it says hello.'
            : 'The packet could not be sent from this computer.'
          : errorText(r, 'Not sent.')
      )
    );
  const remove = () =>
    confirm(`Remove ${m.name}? It can no longer join this hub with its token.`) &&
    api(`api/hub/members/${enc(m.id)}`, { method: 'DELETE' }).then((r) =>
      r.ok ? reload() : setMsg(errorText(r, 'Not removed.'))
    );
  return html`<${ComputerCard}
    name=${m.name}
    role="member"
    online=${m.online}
    state=${m.online ? 'Online' : m.lastSeen ? `Offline · last seen ${ago(m.lastSeen)}` : 'Never seen'}
    workspaces=${wss.filter((w) => w.host === m.id).map((w) => w.name)}
    clis=${m.clis ?? []}
    more=${html`${msg && html`<p class="meta" role="status">${msg}</p>`}
    ${open && html`<${MemberDetails} m=${m} reload=${reload} />`}`}
  >
    <button class="btn small" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      ${open ? 'Hide details' : 'Details and log'}
    </button>
    ${!m.online && m.wakeMac && html`<button class="btn small primary" onClick=${wake}>Wake</button>`}
    <button class="btn small" onClick=${remove}>Remove</button>
  <//>`;
}

/** A join token for a new member: shown once. */
function AddComputer({ onDone }) {
  const [name, setName] = useState('');
  const [token, setToken] = useState(null);
  const [err, setErr] = useState('');
  const add = async (e) => {
    e.preventDefault();
    const r = await api('api/hub/members', { method: 'POST', body: { name: name.trim() } });
    if (!r.ok) return setErr(errorText(r, 'Could not add the computer.'));
    setToken({ name: r.json.data.name, token: r.json.data.token });
    setName('');
    onDone();
  };
  return html`<form class="pg-box" onSubmit=${add}>
    <h2>Add a computer</h2>
    <div class="field inline">
      <label for="mc-name">Computer name</label>
      <input
        id="mc-name"
        value=${name}
        onInput=${(e) => setName(e.target.value)}
        placeholder="e.g. office-pc"
        required
      />
      <button class="btn primary small">Create its join token</button>
    </div>
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${token &&
    html`<div class="token" role="status">
      <p>Token for <strong>${token.name}</strong>. It is shown <strong>only once</strong>: copy it now.</p>
      <code class="secret">${token.token}</code>
      <p class="hint">
        On that computer, open Conclave's setup, choose "Extra computer (joins a hub)" and paste this hub's address and
        the token.
      </p>
    </div>`}
  </form>`;
}

export function ComputersPage() {
  const [member] = useApi('api/member');
  const [members, reload] = useApi('api/hub/members');
  const [wss] = useApi('api/workspaces');
  const [clis] = useApi('api/clis');
  const [sessions] = useApi('api/sessions');
  const [adding, setAdding] = useState(false);
  const ws = Array.isArray(wss) ? wss : [];
  const live = Array.isArray(sessions) ? sessions.filter((x) => x.pid).length : 0;
  return html`<main class="page wide">
    <${PageHead}
      title="Computers"
      lead="This computer is the hub. Other computers join as members and host their own workspaces."
    >
      <button class="btn primary" aria-expanded=${adding} onClick=${() => setAdding(!adding)}>Add a computer</button>
    <//>
    ${member?.configured &&
    html`<p class="pg-note">This computer works for a hub: ${member.status?.state ?? 'unknown'}.</p>`}
    ${adding && html`<${AddComputer} onDone=${reload} />`} ${loading(members)}${failed(members)}
    <ul class="pg-cards grid wide-cards">
      <${ComputerCard}
        name="This computer"
        role="hub"
        online=${true}
        state=${`Online · ${live} session${live === 1 ? '' : 's'}`}
        workspaces=${ws.filter((w) => !w.host || w.host === 'local').map((w) => w.name)}
        clis=${(Array.isArray(clis) ? clis : []).filter((c) => c.kind === 'agent' && c.installed).map((c) => c.id)}
      >
        <a class="btn small" href=${BASE + 'sessions'} onClick=${link('/sessions')}>Sessions</a>
      <//>
      ${(Array.isArray(members) ? members : []).map(
        (m) => html`<${MemberCard} key=${m.id} m=${m} wss=${ws} reload=${reload} />`
      )}
    </ul>
    <p class="pg-note">
      A member keeps working when the hub is offline; its sessions rejoin the hub when it comes back. Members connect
      only over Tailscale or your local network.
    </p>
  </main>`;
}

// ------------------------------------------------------------------------------------------- Settings

const SETTINGS = [
  'Your profile',
  'Coding agents',
  'Models',
  'Computers',
  'Meetings',
  'Safety',
  'Remote access',
  'Backups',
  'Appearance',
  'Announcement',
  'Notifications',
  'Classic view',
  'Setup',
];

/** Per device: what a new meeting starts with (read by the new-meeting dialog). */
export const MEETING_DEFAULTS_KEY = 'conclave-meeting-defaults';
export function meetingDefaults() {
  const d = { maxRounds: 3, maxChars: 2000, turnTimeoutSec: 300, maxMinutes: 60, leadModerates: true };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(MEETING_DEFAULTS_KEY) || '{}') };
  } catch {
    return d;
  }
}

function MeetingSettings() {
  const [v, setV] = useState(meetingDefaults);
  const [msg, setMsg] = useState('');
  const num = (k, label, min, max, unit) =>
    html`<div class="field inline">
      <label for=${'md-' + k}>${label}</label>
      <input
        id=${'md-' + k}
        type="number"
        min=${min}
        max=${max}
        value=${v[k]}
        onInput=${(e) => setV({ ...v, [k]: Number(e.target.value) })}
      />
      <span class="meta">${unit}</span>
    </div>`;
  const save = () => {
    localStorage.setItem(MEETING_DEFAULTS_KEY, JSON.stringify(v));
    setMsg('Saved on this device.');
  };
  return html`<p class="meta">What a new meeting starts with. You can still change each meeting when you start it.</p>
    ${num('maxRounds', 'Rounds', 1, 10, 'at most')} ${num('maxChars', 'Turn length', 200, 8000, 'characters')}
    ${num('turnTimeoutSec', 'Skip a turn after', 30, 1800, 'seconds')}
    ${num('maxMinutes', 'End the meeting after', 1, 240, 'minutes')}
    <label class="radio"
      ><input
        type="checkbox"
        checked=${v.leadModerates}
        onChange=${(e) => setV({ ...v, leadModerates: e.target.checked })}
      />
      The workspace lead moderates when it takes part</label
    >
    <div class="pg-actions">
      <button class="btn small primary" onClick=${save}>Save</button><span class="meta">${msg}</span>
    </div>`;
}

function Safety() {
  const [agents, reloadAgents] = useApi('api/agents');
  const [settings, reloadSettings] = useApi('api/settings');
  const [estop, reloadEstop] = useApi('api/agents/estop');
  const [msg, setMsg] = useState('');
  const list = Array.isArray(agents) ? agents : [];
  const holdSkills = list.length > 0 && list.every((a) => a.permissions?.autoApproveSkills === false);
  const setHold = async (on) => {
    const bad = [];
    for (const a of list) {
      const r = await api(`api/agents/${enc(a.id)}`, {
        method: 'PATCH',
        body: { permissions: { ...a.permissions, autoApproveSkills: !on } },
      });
      if (!r.ok) bad.push(a.name);
    }
    setMsg(bad.length ? `Not saved for ${bad.join(', ')}.` : 'Saved.');
    reloadAgents();
  };
  const setVoice = (on) =>
    api('api/settings', { method: 'PUT', body: { claudeVoiceEnabled: on } }).then((r) => {
      setMsg(r.ok ? 'Saved.' : errorText(r, 'Not saved.'));
      reloadSettings();
    });
  const setStop = (on) =>
    (!on || confirm('Stop every agent now? Meetings pause and no new work starts until you turn it off.')) &&
    api('api/agents/estop', { method: 'POST', body: { on } }).then(reloadEstop);
  const row = (checked, onChange, label, note, disabled = false) =>
    html`<label class="pg-switch">
      <input type="checkbox" checked=${checked} disabled=${disabled} onChange=${(e) => onChange(e.target.checked)} />
      <span class="grow">${label}<span class="meta block">${note}</span></span>
    </label>`;
  return html`${row(
      holdSkills,
      setHold,
      'New skills stay off until I approve them',
      'Every agent: a skill it writes waits under Skills → Waiting for OK. Set per agent on its page.'
    )}
    ${row(
      true,
      () => {},
      'Agents may delegate only inside their org chart',
      'Always on: the server refuses a hand-off to anyone the chart does not allow.',
      true
    )}
    ${row(
      !!settings?.claudeVoiceEnabled,
      setVoice,
      'Voice dictation through Claude',
      'Off for security unless you need it. Self-update runs only when you press Update in the classic view.'
    )}
    ${row(!!estop?.active, setStop, 'Emergency stop', 'Stops every agent until you turn it off.')}
    <span class="meta">${msg}</span>`;
}

/** Per device: text size and the face new agents get. */
export const APPEARANCE_KEY = 'conclave-appearance';
export function appearance() {
  const defaults = {
    zoom: 1,
    avatarStyle: AVATAR_STYLES[0],
    characterQuality: matchMedia('(max-width: 560px)').matches ? 'medium' : 'high',
    meetingSound: meetingSound(),
  };
  try {
    const value = { ...defaults, ...JSON.parse(localStorage.getItem(APPEARANCE_KEY) || '{}') };
    if (!Object.hasOwn(QUALITY, value.characterQuality)) value.characterQuality = defaults.characterQuality;
    value.meetingSound = meetingSound(value.meetingSound);
    return value;
  } catch {
    return defaults;
  }
}

export function saveAppearance(changes) {
  const current = appearance();
  const next = { ...current, ...changes, meetingSound: { ...current.meetingSound, ...changes.meetingSound } };
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(next));
  } catch {
    // The control still works for this visit when storage is blocked.
  }
  return next;
}

export function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return reduced;
}

const applyAppearance = (value = appearance()) => {
  document.body.style.zoom = String(value.zoom);
};
applyAppearance();

function Appearance() {
  const [v, setV] = useState(appearance);
  const reduced = useReducedMotion();
  const set = (changes) => {
    const next = saveAppearance(changes);
    setV(next);
    applyAppearance(next);
  };
  const sound = v.meetingSound;
  const setMuted = (e) => set({ meetingSound: { muted: !e.currentTarget.checked } });
  const setVoice = (e) => set({ meetingSound: { voice: e.currentTarget.value } });
  const setVolume = (e) => set({ meetingSound: { volume: e.currentTarget.valueAsNumber } });
  return html`<p class="meta">Kept on this device.</p>
    <fieldset>
      <legend>Text size</legend>
      ${[
        [0.9, 'Small'],
        [1, 'Normal'],
        [1.15, 'Large'],
      ].map(
        ([z, l]) =>
          html`<label class="radio" key=${z}
            ><input type="radio" name="zoom" checked=${v.zoom === z} onChange=${() => set({ zoom: z })} />${l}</label
          >`
      )}
    </fieldset>
    <fieldset>
      <legend>Messages</legend>
      ${[
        ['conclave-link-previews', 'Show link previews', '0', true],
        ['conclave-images-collapsed', 'Collapse image previews by default', '1', false],
      ].map(
        ([k, l, on, inverted]) =>
          html`<label class="check" key=${k}
            ><input
              type="checkbox"
              defaultChecked=${inverted ? localStorage.getItem(k) !== on : localStorage.getItem(k) === on}
              onChange=${(e) =>
                e.currentTarget.checked === inverted ? localStorage.removeItem(k) : localStorage.setItem(k, on)}
            />${l}</label
          >`
      )}
    </fieldset>
    <fieldset disabled=${reduced}>
      <legend>Character quality</legend>
      ${[
        ['ultra', 'Ultra (60 fps)'],
        ['high', 'High (30 fps)'],
        ['medium', 'Medium (15 fps)'],
        ['low', 'Low (5 fps)'],
        ['avatar', 'Avatar only'],
      ].map(
        ([quality, label]) =>
          html` <label class="radio" key=${quality}>
            <input
              type="radio"
              name="character-quality"
              checked=${(reduced ? 'avatar' : v.characterQuality) === quality}
              onChange=${() => set({ characterQuality: quality })}
            />
            ${label}
          </label>`
      )}
    </fieldset>
    ${reduced && html`<p class="meta">Reduced motion is on.</p>`}
    <fieldset>
      <legend>Meeting sound</legend>
      <label class="check">
        <input type="checkbox" checked=${!sound.muted} onChange=${setMuted} /> Play meeting sound
      </label>
      <div class="pick-row">
        <label for="appearance-voice">Voice</label>
        <select id="appearance-voice" value=${sound.voice} onChange=${setVoice}>
          <option value="babble">Babble</option>
          <option value="browser">Browser (local)</option>
        </select>
      </div>
      <div class="pick-row">
        <label for="appearance-volume">Volume</label>
        <input
          id="appearance-volume"
          type="range"
          min="0"
          max="1"
          step="0.05"
          value=${sound.volume}
          onInput=${setVolume}
        />
      </div>
    </fieldset>
    <h2>Face style for new agents</h2>
    <div class="pg-faces">
      ${AVATAR_STYLES.map(
        (st) =>
          html`<button
            key=${st}
            class=${'pg-face' + (st === v.avatarStyle ? ' on' : '')}
            aria-pressed=${st === v.avatarStyle}
            onClick=${() => set({ avatarStyle: st })}
          >
            <img src=${avatarUrl(st, 'Conclave')} alt=${st} width="56" height="56" />
          </button>`
      )}
    </div>`;
}

/** Notifications (Mattermost parity C10): the levels follow the user; the browser permission is per device. */
function NotifySettings() {
  const [p] = useApi('api/me/prefs');
  const [v, setV] = useState(null);
  const [kw, setKw] = useState('');
  const [msg, setMsg] = useState('');
  const [perm, setPerm] = useState(() => ('Notification' in window ? Notification.permission : 'unsupported'));
  if (!p || p.error) return loading(p) || failed(p);
  const n = v ?? { ...NOTIFY0, ...p.notify };
  const save = async (next) => {
    setV(next);
    const r = await api('api/me/notify', { method: 'PUT', body: next });
    setMsg(r.ok ? 'Saved.' : errorText(r, 'Could not save.'));
    if (r.ok) refreshNotifyPrefs();
  };
  const addKw = (e) => {
    e.preventDefault();
    const w = kw.trim();
    if (w.length < 2 || n.keywords.includes(w)) return;
    setKw('');
    save({ ...n, keywords: [...n.keywords, w].slice(0, 20) });
  };
  const levels = { all: 'Every new message', mentions: 'Mentions, direct messages and keywords', none: 'Nothing' };
  const own = Object.entries(n.channels);
  return html`<p class="meta">
      These follow you on every device. Do not disturb (your status menu) silences everything.
    </p>
    <h2>Desktop notifications on this device</h2>
    ${perm === 'granted'
      ? html`<p>Allowed in this browser.</p>`
      : perm === 'denied'
        ? html`<p class="hint">
            Blocked in this browser. Allow notifications for this site in the browser's site settings.
          </p>`
        : perm === 'unsupported'
          ? html`<p class="hint">This browser cannot show notifications.</p>`
          : html`<button class="btn primary" onClick=${async () => setPerm(await Notification.requestPermission())}>
              Allow desktop notifications
            </button>`}
    <fieldset>
      <legend>Notify me about</legend>
      ${Object.entries(levels).map(
        ([k, l]) =>
          html`<label class="radio" key=${k}
            ><input
              type="radio"
              name="nt-level"
              checked=${n.desktop === k}
              onChange=${() => save({ ...n, desktop: k })}
            />${l}</label
          >`
      )}
    </fieldset>
    <label class="check"
      ><input
        type="checkbox"
        checked=${n.sound}
        onChange=${(e) => save({ ...n, sound: e.currentTarget.checked })}
      />Play a sound</label
    >
    <h2>Keywords</h2>
    <p class="hint">A message with one of these words notifies you like a mention (any case, whole word).</p>
    <form class="row-btns start" onSubmit=${addKw}>
      <label class="sr-only" for="nt-kw">New keyword</label>
      <input
        id="nt-kw"
        maxlength="40"
        value=${kw}
        placeholder="deploy"
        onInput=${(e) => setKw(e.currentTarget.value)}
      />
      <button class="btn" disabled=${n.keywords.length >= 20}>Add</button>
    </form>
    <ul class="chips">
      ${n.keywords.map(
        (w) =>
          html`<li key=${w}>
            ${w}
            <button
              type="button"
              class="linkish small"
              aria-label=${'Remove ' + w}
              onClick=${() => save({ ...n, keywords: n.keywords.filter((x) => x !== w) })}
            >
              ×
            </button>
          </li>`
      )}
    </ul>
    ${own.length > 0 &&
    html`<h2>Channels with their own setting</h2>
      <ul class="plain">
        ${own.map(
          ([k, lv]) =>
            html`<li key=${k}>
              ${k.replace(':', ' · ')}: ${levels[lv]}
              <button
                type="button"
                class="linkish small"
                onClick=${() => {
                  const channels = { ...n.channels };
                  delete channels[k];
                  save({ ...n, channels });
                }}
              >
                Use default
              </button>
            </li>`
        )}
      </ul>`}
    ${msg && html`<p class="meta" role="status">${msg}</p>`}`;
}

function RemoteAccess() {
  const [t] = useApi('api/tunnel/status');
  if (!t || t.error) return loading(t) || failed(t);
  return html`<dl class="facts">
      <dt>Tunnel</dt>
      <dd>${t.running ? html`running · <a href=${t.url} target="_blank" rel="noopener">${t.url}</a>` : 'off'}</dd>
      <dt>Login</dt>
      <dd>${t.loginConfigured ? 'password set' : 'no password: anyone with the link gets in'}</dd>
    </dl>
    <p class="meta">Turn the tunnel on or off in the classic Conclave settings (System → Remote access).</p>`;
}

function Backups() {
  const [b, reload] = useApi('api/config-backups');
  const [msg, setMsg] = useState('');
  if (!b || b.error) return loading(b) || failed(b);
  const now = () =>
    api('api/config-backups', { method: 'POST', body: {} }).then((r) => {
      setMsg(r.ok ? 'Backed up.' : errorText(r, 'Not backed up.'));
      reload();
    });
  const restore = (id) =>
    confirm(`Restore the settings from ${id}? A copy of the current ones is taken first.`) &&
    api(`api/config-backups/${enc(id)}/restore`, { method: 'POST', body: {} }).then((r) =>
      setMsg(r.ok ? 'Restored.' : errorText(r, 'Not restored.'))
    );
  return html`<p class="meta">
      Settings are copied to ${b.dir} when they change. Keeps ${b.settings.keepCount} copies, ${b.settings.keepDays}
      days.
    </p>
    <div class="pg-actions">
      <button class="btn small primary" onClick=${now}>Back up now</button><span class="meta">${msg}</span>
    </div>
    <ul class="list">
      ${b.backups.slice(0, 20).map(
        (x) =>
          html`<li key=${x.id} class="row">
            <span class="grow"
              >${new Date(x.createdAt).toLocaleString()}<span class="meta block"
                >${x.reason} · ${x.files.map((f) => f.name).join(', ')}</span
              ></span
            >
            <button class="btn small" onClick=${() => restore(x.id)}>Restore</button>
          </li>`
      )}
    </ul>`;
}

/** The banner every person sees under the header (admin only); each person can close it on their device. */
function AnnouncementSettings({ me }) {
  const [cur, reload] = useApi('api/announcement');
  const [text, setText] = useState(null);
  const [msg, setMsg] = useState('');
  const value = text ?? cur?.text ?? '';
  const save = async (t) => {
    const r = await api('api/announcement', { method: 'PUT', body: { text: t } });
    setMsg(r.ok ? (t.trim() ? 'Shown to everyone. Reload a page to see it.' : 'Removed.') : errorText(r, 'Not saved.'));
    if (r.ok) (setText(null), reload());
  };
  if (me?.role && me.role !== 'admin') return html`<p class="hint">Only an admin can set the announcement.</p>`;
  return html`<form
    class="pg-card"
    onSubmit=${(e) => {
      e.preventDefault();
      save(value);
    }}
  >
    <label for="ann-text"><strong>Announcement banner</strong></label>
    <p class="hint">One line under the header for everyone, for example planned downtime. Empty removes it.</p>
    <input id="ann-text" maxlength="300" value=${value} onInput=${(e) => setText(e.currentTarget.value)} />
    <div class="row-btns">
      <button class="btn primary">Save</button>
      ${cur?.text && html`<button type="button" class="btn" onClick=${() => save('')}>Remove</button>`}
      ${msg && html`<span class="meta" role="status">${msg}</span>`}
    </div>
  </form>`;
}

export function SettingsPage({ me }) {
  const [tab, setTab] = useState('Your profile');
  return html`<div class="pg-two">
    <${SideNav} label="Settings sections" title="Settings">
      <ul class="pg-nav-list plain">
        ${SETTINGS.map(
          (t) =>
            html`<li key=${t}>
              <button
                class=${t === tab ? 'on' : ''}
                aria-current=${t === tab ? 'true' : undefined}
                onClick=${() => setTab(t)}
              >
                ${t}
              </button>
            </li>`
        )}
      </ul>
    <//>
    <main class="pg-main pg-settings">
      <h2 class="pg-settings-title">${tab}</h2>
      ${tab === 'Your profile' && html`<${ProfileStep} me=${me} onSaved=${() => {}} />`}
      ${tab === 'Coding agents' && html`<${AgentsStep} />`} ${tab === 'Models' && html`<${ModelsStep} />`}
      ${tab === 'Computers' && html`<${ComputersStep} />`} ${tab === 'Remote access' && html`<${RemoteAccess} />`}
      ${tab === 'Backups' && html`<${Backups} />`} ${tab === 'Meetings' && html`<${MeetingSettings} />`}
      ${tab === 'Safety' && html`<${Safety} />`} ${tab === 'Appearance' && html`<${Appearance} />`}
      ${tab === 'Announcement' && html`<${AnnouncementSettings} me=${me} />`}
      ${tab === 'Classic view' &&
      html`<p>
          The classic Conclave view: one terminal per tab, split panes, files, git, respawn and every system setting.
        </p>
        <a class="btn primary" href=${BASE + 'index.html'} target="_blank" rel="noopener">Open the classic view</a>`}
      ${tab === 'Notifications' && html`<${NotifySettings} />`}
      ${tab === 'Setup' &&
      html`<p>Run the first-run setup again. Nothing is deleted; every step can be skipped.</p>
        <a class="btn primary" href=${BASE + 'setup'} onClick=${link('/setup')}>Open setup</a>`}
    </main>
  </div>`;
}

// ------------------------------------------------------------------------------------------- Sessions

/** A plain session in a case folder, outside any agent. Agent sessions start from Agents → Goals. */
function NewSession({ onDone }) {
  const [cases] = useApi('api/cases');
  const [clis] = useApi('api/clis');
  const [c, setC] = useState('');
  const [mode, setMode] = useState('claude');
  const [msg, setMsg] = useState('');
  const go = async () => {
    const r = await api('api/quick-start', { method: 'POST', body: { ...(c ? { caseName: c } : {}), mode } });
    const ok = r.ok && r.json?.success !== false; // quick-start answers a refusal with 200 + success:false
    setMsg(ok ? '' : errorText(r, 'Did not start.'));
    if (ok) onDone(r.json?.data?.sessionId ?? r.json?.data?.session?.id);
  };
  return html`<section class="pg-box" aria-labelledby="ns-h">
    <h2 id="ns-h">New session</h2>
    <p class="meta">A plain session in a folder. Agent sessions start from Agents → Goals.</p>
    <div class="pg-actions">
      <select aria-label="Folder" value=${c} onChange=${(e) => setC(e.target.value)}>
        <option value="">Default folder</option>
        ${(Array.isArray(cases) ? cases : []).map(
          (x) => html`<option key=${x.name} value=${x.name}>${x.name}</option>`
        )}
      </select>
      <select aria-label="Coding agent" value=${mode} onChange=${(e) => setMode(e.target.value)}>
        ${(Array.isArray(clis) ? clis : [])
          .filter((x) => x.kind === 'agent' && x.installed)
          .map((x) => html`<option key=${x.id} value=${x.id}>${x.name ?? x.id}</option>`)}
      </select>
      <button class="btn small primary" onClick=${go}>Start</button>
      <span class="meta">${msg}</span>
    </div>
  </section>`;
}

/** Reopens a past Claude conversation in its folder (POST /api/sessions with resumeSessionId). */
async function resume(h, onDone) {
  const r = await api('api/sessions', {
    method: 'POST',
    body: { workingDir: h.workingDir, mode: 'claude', resumeSessionId: h.sessionId },
  });
  const id = r.json?.data?.session?.id ?? r.json?.session?.id;
  if (!r.ok || !id) return alert(errorText(r, 'Did not resume.'));
  await api(`api/sessions/${enc(id)}/interactive`, { method: 'POST', body: {} });
  onDone();
}

const sessionState = (s) =>
  !s.pid || s.paneExit ? 'stopped' : s.status === 'busy' || s.isWorking ? 'working' : 'idle';
const lastDir = (p) => (p || '').split('/').filter(Boolean).pop() || p;

/** Sessions: the live ones in their own column; the picked one's terminal, a new session, or the history. */
export function SessionsPage() {
  const [list, reload] = useApi('api/sessions');
  const [hist] = useApi('api/history/sessions');
  const [view, setView] = useState(null); // session id, 'new' or 'history'
  useEffect(() => {
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, []);
  const sessions = Array.isArray(list) ? list : [];
  const open = view === 'new' || view === 'history' ? null : (sessions.find((x) => x.id === view) ?? sessions[0]);
  const close = (s) =>
    confirm(`Close ${s.name || s.id}? Its terminal ends.`) &&
    api(`api/sessions/${enc(s.id)}`, { method: 'DELETE' }).then(() => {
      setView(null);
      reload();
    });
  const interrupt = (s) => api(`api/sessions/${enc(s.id)}/input`, { method: 'POST', body: { input: '\x1b' } });
  const restart = (s) =>
    api(`api/sessions/${enc(s.id)}/interactive`, { method: 'POST', body: { clearBreaker: true } }).then(reload);
  return html`<div class="pg-two">
    <${SideNav}
      label="Sessions"
      title="Sessions"
      action=${html`<button class="btn small primary" onClick=${() => setView('new')}>New session</button>`}
    >
      ${loading(list)}${failed(list)}
      <ul class="pg-nav-list">
        ${sessions.map(
          (s) =>
            html`<li key=${s.id}>
              <button
                class=${open?.id === s.id ? 'on' : ''}
                aria-current=${open?.id === s.id ? 'true' : undefined}
                onClick=${() => setView(s.id)}
              >
                <span class=${'dot st-' + sessionState(s)} aria-hidden="true"></span>
                <span class="grow"
                  ><span class="name">${s.name || s.id}</span
                  ><span class="sub">${s.mode} · ${lastDir(s.workingDir)} · ${sessionState(s)}</span></span
                >
              </button>
            </li>`
        )}
      </ul>
      <span class="pg-nav-fill"></span>
      <button class=${'pg-nav-link' + (view === 'history' ? ' on' : '')} onClick=${() => setView('history')}>
        History and resume (past sessions)
      </button>
    <//>
    <main class="pg-main pg-term-main">
      ${view === 'new' &&
      html`<${NewSession}
        onDone=${(id) => {
          setView(id ?? null);
          reload();
        }}
      />`}
      ${view === 'history' &&
      html`<h2>History</h2>
        ${hist?.sessions?.length
          ? html`<ul class="list">
              ${hist.sessions.slice(0, 30).map(
                (h) =>
                  html`<li key=${h.sessionId} class="row">
                    <span class="grow"
                      ><span class="name">${(h.lastPrompt || h.firstPrompt || h.sessionId).slice(0, 120)}</span
                      ><span class="meta block">${h.workingDir}${h.gitBranch ? ` · ${h.gitBranch}` : ''}</span></span
                    >
                    <span class="meta">${ago(Date.parse(h.lastModified))}</span>
                    <button
                      class="btn small"
                      onClick=${() =>
                        resume(h, () => {
                          setView(null);
                          reload();
                        })}
                    >
                      Resume
                    </button>
                  </li>`
              )}
            </ul>`
          : html`<p class="hint">No earlier conversations.</p>`}`}
      ${open &&
      html`<header class="pg-term-head">
          <h2>${open.name || open.id}</h2>
          <span class="meta">${open.mode} · ${open.workingDir} · ${sessionState(open)}</span>
          <span class="spacer"></span>
          <button class="btn small" onClick=${() => interrupt(open)}>Interrupt</button>
          ${sessionState(open) === 'stopped' &&
          html`<button class="btn small" onClick=${() => restart(open)}>Restart</button>`}
          <button class="btn small" onClick=${() => close(open)}>Close</button>
        </header>
        <div class="pg-term-box">
          <iframe
            class="term-frame"
            title=${`Terminal of ${open.name || open.id}`}
            src=${BASE + 'session/' + enc(open.id)}
            key=${open.id}
          ></iframe>
          <div class="pg-term-foot">
            Files · Git status · Edit history · Respawn · Last response:
            <a href=${BASE + 'index.html'} target="_blank" rel="noopener">open the classic view</a>
          </div>
        </div>`}
      ${!open &&
      view !== 'new' &&
      view !== 'history' &&
      list &&
      !list.error &&
      html`<${Empty}
        title="No session is running"
        action=${html`<button class="btn primary" onClick=${() => setView('new')}>New session</button>`}
      >
        Start a plain session in a folder, or give an agent a goal from Agents. Past conversations are under History and
        resume.
      <//>`}
    </main>
  </div>`;
}

/** The workspace bar's global entries: [path, label, svg path]. */
export const NAV = [
  ['/activity', 'Activity', 'M22 12h-4l-3 9L9 3l-3 9H2'],
  ['/tasks', 'Task board', 'M3 3h7v18H3zM14 3h7v10h-7z'],
  [
    '/agents',
    'Agents',
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  ],
  ['/skills', 'Skills', 'M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4.5-6.5 4.5 2-7.5L2 9h7z'],
  [
    '/learning',
    'Learning',
    'M5 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4M19 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4M19 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4M7 10l10-4M7 11l10 7',
  ],
  ['/usage', 'Usage', 'M4 20V10M10 20V4M16 20v-7M22 20H2'],
  ['/sessions', 'Sessions', 'M4 17l6-6-6-6M12 19h8'],
  ['/computers', 'Computers', 'M3 4h18v12H3zM8 20h8M12 16v4'],
  [
    '/settings',
    'Settings',
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  ],
];
