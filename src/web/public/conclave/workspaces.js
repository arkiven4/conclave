/**
 * @fileoverview Conclave Home (workspace picker + create) and the workspace overview (BRAINSTORM L
 * step 3, M). The workspace's chat is chat.js. All server text renders as text, never HTML.
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { Empty, PageHead } from './page-controls.js';
import { BASE, link, navigate } from './router.js';
import { agentAvatar, freeProviderForEndpoint, isFreeTierAgent } from './wizard.js';
import { readMarks, useReadMarks } from './chat.js';
import { LogoPicker, WorkspaceLogo } from './workspace-logo.js';

export { agentAvatar } from './wizard.js';

/** When this device last opened a workspace's chat ("opened 12 min ago"), kept per device. */
export function noteOpened(wsId) {
  try {
    localStorage.setItem('conclave-opened:' + wsId, String(Date.now()));
  } catch {
    /* storage blocked */
  }
}
function opened(wsId) {
  const t = +(localStorage.getItem('conclave-opened:' + wsId) || 0);
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

/** Case names allow letters, digits, - and _ only. */
export function caseSlug(name) {
  return (
    name
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'workspace'
  );
}

const list = (r) => (Array.isArray(r.json) ? r.json : (r.json?.data ?? []));

function useData() {
  const [d, setD] = useState({ agents: [], cases: [], org: { nodes: {} }, endpoints: [], ready: false });
  useEffect(() => {
    Promise.all([api('api/agents'), api('api/cases'), api('api/org'), api('api/model-endpoints')]).then(
      ([a, c, o, e]) =>
        setD({
          agents: a.ok ? list(a) : [],
          cases: c.ok ? list(c) : [],
          org: o.ok ? o.json.data : { nodes: {} },
          endpoints: e.ok ? list(e) : [],
          ready: true,
        })
    );
  }, []);
  return d;
}

function AgentPicker({ agents, picked, lead, onChange, idPrefix }) {
  if (agents.length === 0) return html`<p class="hint">No agents yet. Create them on the Agents page or in setup.</p>`;
  return html`<fieldset class="bare">
    <legend>Agents in this workspace</legend>
    <div class="agent-picks">
      ${agents.map(
        (a) =>
          html`<label class="check pick-agent" key=${a.id}>
            <input
              type="checkbox"
              id=${idPrefix + a.id}
              checked=${picked.includes(a.id)}
              disabled=${a.id === lead}
              onChange=${(e) =>
                onChange(e.currentTarget.checked ? [...picked, a.id] : picked.filter((x) => x !== a.id))}
            />
            <img class="av" src=${agentAvatar(a)} alt="" width="32" height="32" />
            <span><span class="name">${a.name}</span><span class="meta"> · ${a.role || a.preferredCli}</span></span>
          </label>`
      )}
    </div>
  </fieldset>`;
}

// ---------------------------------------------------------------- folder picker

/** Folders only, one level at a time, through the server's path picker (its roots and blocked trees). */
function FolderPicker({ start, onPick, onClose }) {
  const [at, setAt] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const open = async (path) => {
    setLoading(true);
    const r = await api('api/filesystem/browse' + (path ? '?path=' + encodeURIComponent(path) : ''));
    setLoading(false);
    if (!r.ok) return setErr(errorText(r, 'Could not open that folder.'));
    setErr('');
    setAt(r.json.data);
  };
  useEffect(() => {
    void open(start);
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const dirs = at ? at.entries.filter((e) => e.type === 'directory') : [];
  return html`<div class="picker" role="group" aria-label="Choose a folder">
    <div class="picker-head">
      <button
        type="button"
        class="icon-btn"
        disabled=${loading || !at?.parent}
        onClick=${() => open(at.parent)}
        aria-label="Up one folder"
        title="Up"
      >
        ↑
      </button>
      <code class="picker-path">${loading && !at ? 'Loading…' : at ? at.path : 'Loading…'}</code>
    </div>
    ${err && html`<p class="error" role="alert">${err}</p>`}
    <ul class="picker-list">
      ${dirs.map(
        (d) =>
          html`<li key=${d.path}>
            <button type="button" disabled=${loading} onClick=${() => open(d.path)}>
              <span aria-hidden="true">📁</span> ${d.name}
            </button>
          </li>`
      )}
      ${at && dirs.length === 0 && html`<li class="hint">No folders inside.</li>`}
    </ul>
    <div class="picker-foot">
      <button type="button" class="btn" onClick=${onClose}>Cancel</button>
      <span class="spacer"></span>
      <button type="button" class="btn primary" disabled=${loading || !at} onClick=${() => onPick(at.path)}>
        Use this folder
      </button>
    </div>
  </div>`;
}

// ---------------------------------------------------------------- create

/** Suggested lead: whoever leads in the company org (under the human, with people under them). */
export function suggestLead(agents, org, endpoints = []) {
  const eligible = agents.filter((a) => !isFreeTierAgent(a, endpoints));
  const n = org?.nodes || {};
  return (
    (eligible.find((a) => n[a.id]?.reportsTo === 'human' && n[a.id]?.canDelegateTo?.length) ?? eligible[0])?.id ?? ''
  );
}

function NewWorkspace({ agents, cases, org, endpoints, onCancel }) {
  const lead0 = suggestLead(agents, org, endpoints);
  const [f, setF] = useState({
    name: '',
    folder: 'new',
    path: '',
    lead: lead0,
    picked: agents.map((a) => a.id),
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [logo, setLogo] = useState();
  const [readingLogo, setReadingLogo] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.currentTarget.value });
  const path = f.path.trim().replace(/\/+$/, '');
  const known = cases.find((c) => c.path === path);

  async function submit(e) {
    e.preventDefault();
    if (busy || readingLogo) return;
    const name = f.name.trim();
    if (!name) return setErr('Workspace name is required.');
    setBusy(true);
    setErr('');
    let caseName = known?.name;
    if (f.folder === 'existing' && !known) {
      if (!path) {
        setBusy(false);
        return setErr('Choose a folder, or pick "A new folder".');
      }
      // A folder outside the cases folder becomes a linked case named after the workspace.
      caseName = caseSlug(name || path.split('/').pop());
      const c = await api('api/cases/link', { method: 'POST', body: { name: caseName, path } });
      if (!c.ok && c.status !== 409) {
        setBusy(false);
        return setErr(errorText(c, 'Could not use that folder.'));
      }
    }
    if (f.folder === 'new') {
      caseName = caseSlug(name);
      if (!cases.some((x) => x.name === caseName)) {
        const c = await api('api/cases', { method: 'POST', body: { name: caseName } });
        if (!c.ok && c.status !== 409) {
          setBusy(false);
          return setErr(errorText(c, 'Could not create the folder.'));
        }
      }
    }
    const team = f.lead ? [...new Set([f.lead, ...f.picked])] : f.picked;
    const r = await api('api/workspaces', {
      method: 'POST',
      body: { name, caseName, ...(f.lead ? { lead: f.lead } : {}), agents: team, logo },
    });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r, 'Could not create the workspace.'));
    navigate('/w/' + encodeURIComponent(r.json.data.id));
  }

  return html`<form class="panel stack" onSubmit=${submit} aria-labelledby="nw-h">
    <h2 id="nw-h">New workspace</h2>
    <div class="field">
      <label for="nw-name">Name</label>
      <input id="nw-name" value=${f.name} onInput=${set('name')} maxlength="60" required placeholder="e.g. Shop app" />
    </div>
    <${LogoPicker}
      ws=${{ name: f.name, logo }}
      onChange=${setLogo}
      busy=${busy || readingLogo}
      onBusy=${setReadingLogo}
    />
    <fieldset class="bare">
      <legend>Main folder</legend>
      <label class="check"
        ><input type="radio" name="nw-folder" value="new" checked=${f.folder === 'new'} onChange=${set('folder')} /> A
        new folder</label
      >
      ${f.folder === 'new' &&
      html`<span class="hint"
        >Created as <code>${caseSlug(f.name.trim() || 'workspace')}</code> in your cases folder.</span
      >`}
      <label class="check"
        ><input
          type="radio"
          name="nw-folder"
          value="existing"
          checked=${f.folder === 'existing'}
          onChange=${set('folder')}
        />
        A folder you already have</label
      >
      ${f.folder === 'existing' &&
      html`<div class="field">
          <label for="nw-path">Folder</label>
          <div class="name-row">
            <input
              id="nw-path"
              value=${f.path}
              onInput=${set('path')}
              placeholder="/home/you/projects/shop-app"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="button" class="btn" onClick=${() => setBrowsing(true)}>Browse…</button>
          </div>
          ${known && html`<span class="hint">Already a case: <code>${known.name}</code>.</span>`}
        </div>
        ${browsing &&
        html`<${FolderPicker}
          start=${path || undefined}
          onPick=${(p) => (setF({ ...f, path: p }), setBrowsing(false))}
          onClose=${() => setBrowsing(false)}
        />`}
        ${cases.length > 0 &&
        html`<div class="chips" aria-label="Your cases">
          ${cases.map(
            (c) =>
              html`<button
                type="button"
                class=${'chip' + (known?.name === c.name ? ' on' : '')}
                onClick=${() => setF({ ...f, path: c.path })}
                title=${c.path}
              >
                ${c.name}
              </button>`
          )}
        </div>`}`}
    </fieldset>
    <div class="field">
      <label for="nw-lead">Workspace lead</label>
      <select
        id="nw-lead"
        value=${f.lead}
        onChange=${(e) => {
          const lead = e.currentTarget.value;
          setF({ ...f, lead, picked: lead ? [...new Set([lead, ...f.picked])] : f.picked });
        }}
        aria-describedby="nw-lead-hint"
      >
        <option value="">No lead yet</option>
        ${agents.map((a) => {
          const free = isFreeTierAgent(a, endpoints);
          return html`<option value=${a.id} disabled=${free}>
            ${a.name}${free ? ' (free tier — worker only)' : ''}
          </option>`;
        })}
      </select>
      <span id="nw-lead-hint" class="hint">The lead reports to you, runs meetings and hands work to the others.</span>
    </div>
    <${AgentPicker}
      agents=${agents}
      picked=${f.picked}
      lead=${f.lead}
      idPrefix="nw-a-"
      onChange=${(picked) => setF({ ...f, picked })}
    />
    ${err && html`<p class="error" role="alert">${err}</p>`}
    <div class="wz-foot">
      ${onCancel && html`<button type="button" class="btn" onClick=${onCancel}>Cancel</button>`}
      <span class="spacer"></span>
      <button class="btn primary" disabled=${busy || readingLogo}>${busy ? 'Creating…' : 'Create workspace'}</button>
    </div>
  </form>`;
}

// ---------------------------------------------------------------- home

export function Home() {
  useReadMarks();
  const { agents, cases, org, endpoints, ready } = useData();
  const [list_, setList] = useState(null);
  const [err, setErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [member, setMember] = useState(null);
  const [live, setLive] = useState({});
  const [unreadCount, setUnreadCount] = useState({});
  const [me, setMe] = useState(null);
  useEffect(() => {
    api('api/member').then((r) => r.ok && setMember(r.json.data));
    api('api/conclave/profile').then((r) => r.ok && setMe(r.json.data.profile));
    api('api/workspaces').then((r) => {
      if (!r.ok) return setErr(errorText(r, 'Could not load workspaces.'));
      setList(r.json.data);
      for (const w of r.json.data)
        api(`api/workspaces/${encodeURIComponent(w.id)}/channels`).then((c) => {
          if (!c.ok) return;
          const marks = readMarks(w.id);
          const n = Object.entries(c.json.data.lastTs ?? {}).filter(([ch, ts]) => ts > (marks[ch] ?? 0)).length;
          setUnreadCount((x) => ({ ...x, [w.id]: n }));
        });
      for (const w of r.json.data)
        api(`api/workspaces/${encodeURIComponent(w.id)}/meetings`).then(
          (m) =>
            m.ok &&
            setLive((x) => ({
              ...x,
              [w.id]: (m.json.data ?? []).some((mt) => mt.state === 'running' || mt.state === 'paused'),
            }))
        );
    });
  }, []);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const pathOf = (name) => cases.find((c) => c.name === name)?.path;

  if (member?.configured)
    return html`<main class="page">
      <h1>This computer works for a hub</h1>
      <p class="lead">
        It is a member of the hub at <code>${member.hubUrl}</code>. Your workspaces, agents and chat live there: open
        <a href=${member.hubUrl}>the hub's page</a> to use them. Keep Conclave running here so the hub can send it work.
      </p>
    </main>`;
  const create = html`<button class="btn primary create-ws" onClick=${() => setCreating(true)}>
    + Create a new workspace
  </button>`;
  const liveCount = Object.values(live).filter(Boolean).length;
  const totalUnread = Object.values(unreadCount).reduce((sum, n) => sum + (n || 0), 0);
  const [hideGuide, setHideGuide] = useState(() => localStorage.getItem('conclave-hide-guide') === '1');
  const dismissGuide = () => {
    localStorage.setItem('conclave-hide-guide', '1');
    setHideGuide(true);
  };
  return html`<main class="page home-page">
    <${PageHead}
      title=${`Welcome back${me?.displayName ? `, ${me.displayName}` : ''}`}
      lead="Open a workspace, or make a new one for another project."
      >${ready && list_?.length > 0 && !creating && create}<//
    >
    ${ready &&
    list_ &&
    !creating &&
    html`<section class="home-stats" aria-label="Workspace overview">
      <div class="stat-card">
        <span class="stat-label">Workspaces</span>
        <strong class="stat-value">${list_.length}</strong>
        <span class="stat-meta">${totalUnread > 0 ? `${totalUnread} unread` : 'All caught up'}</span>
      </div>
      <a class="stat-card stat-link" href=${BASE + 'agents'} onClick=${link('/agents')}>
        <span class="stat-label">Agents</span>
        <strong class="stat-value">${agents.length}</strong>
        <span class="stat-meta">Manage team →</span>
      </a>
      <div class=${`stat-card${liveCount > 0 ? ' is-live' : ''}`}>
        <span class="stat-label">Live meetings</span>
        <strong class="stat-value">${liveCount}</strong>
        <span class="stat-meta">${liveCount > 0 ? 'Active now' : 'None running'}</span>
      </div>
      <a class="stat-card stat-link" href=${BASE + 'tasks'} onClick=${link('/tasks')}>
        <span class="stat-label">Quick tools</span>
        <strong class="stat-value">Tasks</strong>
        <span class="stat-meta">Open task board →</span>
      </a>
    </section>`}
    ${ready &&
    list_ &&
    !creating &&
    !hideGuide &&
    html`<section class="quick-guide" aria-label="Quick start guide">
      <div class="quick-guide-head">
        <strong>New to Conclave? Start here in 3 steps</strong>
        <button type="button" class="linkish small" onClick=${dismissGuide}>Got it, hide</button>
      </div>
      <ol class="quick-guide-steps">
        <li>
          <strong>1. Open a workspace:</strong> Each workspace connects to a project folder and its own
          <code>#general</code> chat.
        </li>
        <li>
          <strong>2. Talk to your AI team:</strong> Message <code>#general</code> normally, or type
          <code>@name</code> to ask a specific agent.
        </li>
        <li>
          <strong>3. Run tasks & meetings:</strong> Click <strong>+ Start meeting</strong> under Meetings for a standup,
          or assign tasks in <strong>Agents</strong>.
        </li>
      </ol>
    </section>`}
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${(list_ === null || !ready) && !err && html`<p class="lead">Loading…</p>`}
    ${ready &&
    list_ &&
    (creating
      ? html`<${NewWorkspace}
          agents=${agents}
          cases=${cases}
          org=${org}
          endpoints=${endpoints}
          onCancel=${() => setCreating(false)}
        />`
      : !list_.length &&
        html`<${Empty} title="No workspaces yet" action=${create}>
          A workspace brings a project folder, agents and chat together.
        <//>`)}
    ${list_ &&
    list_.length > 0 &&
    html`<h2 class="sub">Your workspaces</h2>
      <ul class="list grid2">
        ${list_.map((w) => {
          const lead = byId.get(w.lead);
          return html`<li key=${w.id}>
            <a
              class="row ws-row"
              href=${BASE + 'w/' + encodeURIComponent(w.id)}
              onClick=${link('/w/' + encodeURIComponent(w.id))}
            >
              <span class="workspace-card-info">
                <${WorkspaceLogo} ws=${w} />
                <span class="grow">
                  <span class="name">${w.name}</span>
                  <span class="meta block"
                    >${w.agents.length} agent${w.agents.length === 1 ? '' : 's'}${lead ? ` · led by ${lead.name}` : ''}
                    · ${!w.host || w.host === 'local' ? 'this computer' : w.host}</span
                  ><span class="meta block mono ws-path">${pathOf(w.caseName) || w.caseName}</span>
                </span>
              </span>
              <span class="workspace-card-foot">
                ${opened(w.id) && html`<span class="meta">opened ${opened(w.id)}</span>`}
                ${live[w.id] && html`<span class="badge live-badge">Meeting live</span>`}
                ${unreadCount[w.id] > 0 &&
                html`<span class="badge unread-badge" aria-label=${unreadCount[w.id] + ' channels with unread messages'}
                  >${unreadCount[w.id]} unread</span
                >`}
                <span class="ws-faces">
                  ${w.agents.slice(0, 4).map((id) => {
                    const a = byId.get(id);
                    return a && html`<img key=${id} class="av" src=${agentAvatar(a)} alt="" width="28" height="28" />`;
                  })}
                </span>
                <span aria-hidden="true">→</span>
              </span>
            </a>
          </li>`;
        })}
      </ul>`}
  </main>`;
}

// ---------------------------------------------------------------- workspace overview

/**
 * The workspace's org chart as a tree: you at the top, then whoever reports to you (the lead), and so on.
 * An agent whose manager is not in this workspace hangs under you. A cycle stops at the second visit.
 */
function OrgChart({ ws, byId }) {
  const boss = (aid) => {
    const to = ws.org.nodes[aid]?.reportsTo;
    return !to || to === 'human' || !ws.agents.includes(to) ? 'human' : to;
  };
  const seen = new Set();
  const node = (aid) => {
    if (seen.has(aid)) return null;
    seen.add(aid);
    const kids = ws.agents.filter((x) => x !== aid && boss(x) === aid);
    const a = byId.get(aid);
    return html`<li key=${aid}>
      <span class="org-card">
        ${a && html`<img class="av" src=${agentAvatar(a)} alt="" width="28" height="28" />`}
        <span
          ><strong>${a?.name ?? aid}</strong>${ws.lead === aid ? ' · lead' : ''}<span class="meta block"
            >${a?.role ?? ''}</span
          ></span
        >
      </span>
      ${kids.length > 0 &&
      html`<ul>
        ${kids.map(node)}
      </ul>`}
    </li>`;
  };
  const top = ws.agents.filter((aid) => boss(aid) === 'human');
  return html`<ul class="org-tree" aria-label="Who reports to whom">
    <li>
      <span class="org-card you"><strong>You</strong></span>
      ${top.length > 0 &&
      html`<ul>
        ${top.map(node)}
      </ul>`}
    </li>
  </ul>`;
}

export function WorkspacePage({ id, onLogoChange }) {
  const { agents, cases, endpoints } = useData();
  const [ws, setWs] = useState(null);
  const [logoDraft, setLogoDraft] = useState(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [folder, setFolder] = useState({ path: '', access: 'read' });
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editTeam, setEditTeam] = useState(false);
  const [addFolder, setAddFolder] = useState(false);
  const [browsingFolder, setBrowsingFolder] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  useEffect(() => {
    setWs(null);
    setLogoDraft(null);
    api('api/workspaces/' + encodeURIComponent(id)).then((r) => {
      if (r.ok) {
        setWs(r.json.data);
        setNameDraft(r.json.data.name || '');
      } else setErr(errorText(r, 'Workspace not found.'));
    });
  }, [id]);

  async function save(patch, done) {
    setErr('');
    setMsg('');
    const r = await api('api/workspaces/' + encodeURIComponent(id), { method: 'PUT', body: patch });
    if (!r.ok) {
      const back = await api('api/workspaces/' + encodeURIComponent(id));
      if (back.ok) setWs(back.json.data);
      return setErr(errorText(r, 'Could not save.'));
    }
    setWs(r.json.data);
    setMsg(done);
  }
  async function saveLogo() {
    if (!logoDraft || logoBusy) return;
    setLogoBusy(true);
    setErr('');
    setMsg('');
    try {
      const r = await api(
        `api/workspaces/${encodeURIComponent(id)}/logo`,
        logoDraft.kind === 'initials' ? { method: 'DELETE' } : { method: 'PUT', body: logoDraft }
      );
      if (!r.ok) return setErr(errorText(r, 'Could not save the logo.'));
      const saved = r.json.data;
      setWs((current) => (current?.id === saved.id ? { ...current, logo: saved.logo } : current));
      setLogoDraft(null);
      setMsg('Logo saved.');
      onLogoChange(saved.logo);
      window.dispatchEvent(new CustomEvent('conclave:workspace-logo', { detail: saved }));
    } catch {
      setErr('Could not save the logo.');
    } finally {
      setLogoBusy(false);
    }
  }
  async function remove() {
    if (deleting) return;
    setDeleting(true);
    const r = await api('api/workspaces/' + encodeURIComponent(id), { method: 'DELETE' });
    setDeleting(false);
    if (!r.ok) return setErr(errorText(r, 'Could not delete the workspace.'));
    navigate('/home', true);
  }

  if (!ws)
    return html`<main class="page">
      ${err ? html`<p class="error" role="alert">${err}</p>` : html`<p class="lead">Loading…</p>`}
      <a class="btn" href=${BASE + 'home'} onClick=${link('/home')} style="align-self:flex-start">All workspaces</a>
    </main>`;

  const byId = new Map(agents.map((a) => [a.id, a]));
  const main = cases.find((c) => c.name === ws.caseName);
  return html`<main class="page wide stack ws-settings">
    <div class="pg-head">
      <div class="pg-head-text">
        <h1>Workspace settings</h1>
        <p class="lead">
          ${ws.name} · site: ${ws.host === 'local' ? 'this computer' : ws.host} (every agent and folder of this
          workspace lives there)
        </p>
      </div>
    </div>
    ${err && html`<p class="error" role="alert">${err}</p>`} ${msg && html`<p class="ok" role="status">${msg}</p>`}

    <section class="panel stack">
      <form
        class="folder-add"
        onSubmit=${(e) => {
          e.preventDefault();
          const n = nameDraft.trim();
          if (n && n !== ws.name) save({ name: n }, 'Name saved.');
        }}
      >
        <div class="field grow">
          <label for="ws-rename">Workspace name</label>
          <input
            id="ws-rename"
            value=${nameDraft}
            maxlength="60"
            onInput=${(e) => setNameDraft(e.currentTarget.value)}
            required
          />
        </div>
        <button class="btn" disabled=${!nameDraft.trim() || nameDraft.trim() === ws.name}>Save name</button>
      </form>
      <${LogoPicker}
        ws=${{ ...ws, logo: logoDraft || ws.logo }}
        onChange=${setLogoDraft}
        busy=${logoBusy}
        onBusy=${setLogoBusy}
      />
      <div class="row-btns">
        <button type="button" class="btn" disabled=${!logoDraft || logoBusy} onClick=${saveLogo}>Save logo</button>
      </div>
    </section>

    <section class="pg-sec" aria-labelledby="ws-team">
      <div class="pg-sec-head">
        <h2 id="ws-team">Team and org chart</h2>
        <span class="meta grow">Who reports to whom. Agents hand work along this chart.</span>
        <button class="btn" aria-expanded=${editTeam} onClick=${() => setEditTeam(!editTeam)}>
          ${editTeam ? 'Done' : 'Edit team'}
        </button>
      </div>
      ${editTeam &&
      html`<div class="pg-box">
        <div class="field">
          <label for="ws-lead">Workspace lead</label>
          <select
            id="ws-lead"
            value=${ws.lead || ''}
            onChange=${(e) => {
              const lead = e.currentTarget.value;
              save(lead ? { lead, agents: [...new Set([lead, ...ws.agents])] } : { lead: null }, 'Lead saved.');
            }}
          >
            <option value="">No lead</option>
            ${agents.map((a) => {
              const free = isFreeTierAgent(a, endpoints);
              return html`<option value=${a.id} disabled=${free}>
                ${a.name}${free ? ' (free tier — worker only)' : ''}
              </option>`;
            })}
          </select>
        </div>
        <${AgentPicker}
          agents=${agents}
          picked=${ws.agents}
          lead=${ws.lead}
          idPrefix="ws-a-"
          onChange=${(picked) => {
            setWs({ ...ws, agents: picked }); // show the tick now; save() puts the server's answer back
            save({ agents: picked }, 'Team saved.');
          }}
        />
      </div>`}
      <div class="pg-box org-box"><${OrgChart} ws=${ws} byId=${byId} /></div>
    </section>

    <section class="pg-sec" aria-labelledby="ws-folders">
      <div class="pg-sec-head">
        <h2 id="ws-folders">Folders</h2>
        <span class="meta grow">Agents of this workspace can see these. Read-only or editable per folder.</span>
        <button class="btn" aria-expanded=${addFolder} onClick=${() => setAddFolder(!addFolder)}>Add folder</button>
      </div>
      ${addFolder &&
      html`<form
        class="folder-add pg-box"
        onSubmit=${(e) => {
          e.preventDefault();
          save({ folders: [...ws.folders, { path: folder.path.trim(), access: folder.access }] }, 'Folder added.').then(
            () => setFolder({ path: '', access: 'read' })
          );
        }}
      >
        <div class="field grow">
          <label for="wf-path">Folder path</label>
          <div class="name-row">
            <input
              id="wf-path"
              value=${folder.path}
              onInput=${(e) => setFolder({ ...folder, path: e.currentTarget.value })}
              placeholder="/home/you/data"
              required
            />
            <button type="button" class="btn" onClick=${() => setBrowsingFolder(!browsingFolder)}>Browse…</button>
          </div>
          ${browsingFolder &&
          html`<${FolderPicker}
            start=${folder.path.trim() || undefined}
            onPick=${(p) => {
              setFolder({ ...folder, path: p });
              setBrowsingFolder(false);
            }}
            onClose=${() => setBrowsingFolder(false)}
          />`}
        </div>
        <div class="field">
          <label for="wf-access">Access</label>
          <select
            id="wf-access"
            value=${folder.access}
            onChange=${(e) => setFolder({ ...folder, access: e.currentTarget.value })}
          >
            <option value="read">Read only</option>
            <option value="edit">Editable</option>
          </select>
        </div>
        <button class="btn">Add</button>
      </form>`}
      <ul class="list">
        <li class="row">
          <code class="grow">${main?.path || ws.caseName}</code>
          <span class="tag pin">main · sessions start here</span>
          <span class="badge">Editable</span>
        </li>
        ${ws.folders.map(
          (f, i) =>
            html`<li key=${f.path} class="row">
              <code class="grow">${f.path}</code>
              <label class="field inline bare"
                >Access
                <select
                  value=${f.access}
                  onChange=${(e) =>
                    save(
                      { folders: ws.folders.map((x, j) => (j === i ? { ...x, access: e.currentTarget.value } : x)) },
                      'Access saved.'
                    )}
                >
                  <option value="edit">Editable</option>
                  <option value="read">Read only</option>
                </select></label
              >
              <button
                class="btn small"
                aria-label=${'Remove ' + f.path}
                onClick=${() => save({ folders: ws.folders.filter((_, j) => j !== i) }, 'Folder removed.')}
              >
                Remove
              </button>
            </li>`
        )}
      </ul>
      <p class="pg-note">
        Read-only is enforced where the coding agent supports a deny rule (Claude Code). Elsewhere it is a request in
        the agent's instructions, not a sandbox.
      </p>
    </section>

    <section class="panel" aria-labelledby="ws-cost">
      <h2 id="ws-cost">Cost</h2>
      <label class="check"
        ><input
          type="checkbox"
          checked=${!!ws.freeMode}
          aria-describedby="ws-free-hint"
          onChange=${(e) => {
            const freeMode = e.currentTarget.checked;
            setWs({ ...ws, freeMode }); // show the tick now; save() puts the server's answer back
            save({ freeMode }, 'Free mode saved.');
          }}
        />
        Free mode: only the lead uses paid plans</label
      >
      <p id="ws-free-hint" class="hint">
        Every other agent runs only on options that cost nothing: free OpenRouter, Groq, Google Gemini, NVIDIA Build or
        OpenCode Zen models, a model on this computer, or a coding agent you mark below. An agent with none of these in
        its CLI list is not started, and the chat says why. Sessions already running keep their coding agent until they
        end.
      </p>
      <label class="check"
        ><input
          type="checkbox"
          checked=${!!ws.noFreeCloudTiers}
          aria-describedby="ws-nofreecloud-hint"
          onChange=${(e) => {
            const noFreeCloudTiers = e.currentTarget.checked;
            setWs({ ...ws, noFreeCloudTiers });
            save({ noFreeCloudTiers }, 'Saved.');
          }}
        />
        No free cloud tiers here</label
      >
      <p id="ws-nofreecloud-hint" class="hint">
        Refuses all free cloud tiers (OpenRouter, Groq, Google Gemini, NVIDIA Build, OpenCode Zen -free) when starting
        sessions, running tasks or calling models here. Local and paid models still run.
      </p>
      ${(() => {
        const clis = [
          ...new Set(
            ws.agents
              .filter((aid) => aid !== ws.lead)
              .flatMap((aid) => {
                const a = byId.get(aid);
                return a ? (a.cliChain?.length ? a.cliChain : [{ cli: a.preferredCli }]).map((c) => c.cli) : [];
              })
              .filter(Boolean)
          ),
        ];
        if (!clis.length) return null;
        const freeSources = ws.freeSources || [];
        return html`<fieldset class="bare" aria-describedby="ws-free-src-hint">
          <legend>Coding agents that cost you nothing</legend>
          <p id="ws-free-src-hint" class="hint">
            Tick a coding agent you use on a free plan (for example Antigravity with a personal Google account). Free
            mode then lets the team use it.
          </p>
          ${clis.map(
            (cli) =>
              html`<label class="check" key=${cli}
                ><input
                  type="checkbox"
                  checked=${freeSources.includes(cli)}
                  onChange=${(e) => {
                    const next = e.currentTarget.checked
                      ? [...new Set([...freeSources, cli])]
                      : freeSources.filter((x) => x !== cli);
                    setWs({ ...ws, freeSources: next });
                    save({ freeSources: next }, 'Saved.');
                  }}
                />
                ${cli}</label
              >`
          )}
        </fieldset>`;
      })()}
    </section>

    <section class="panel" aria-labelledby="ws-sensitive">
      <h2 id="ws-sensitive">Sensitive data</h2>
      <label class="check"
        ><input
          type="checkbox"
          checked=${!!ws.sensitive}
          aria-describedby="ws-sensitive-hint"
          onChange=${(e) => {
            const sensitive = e.currentTarget.checked;
            setWs({ ...ws, sensitive });
            save({ sensitive }, 'Saved.');
          }}
        />
        This workspace holds sensitive data
      </label>
      <p id="ws-sensitive-hint" class="hint">
        Only a model on this computer may run here, or a source you allow below. Agents keep what they learn here in
        this workspace's project memory. Sessions already running keep their model: close them after you tick this. It
        is not a sandbox: agents of other workspaces run under the same account and could still open the folder.
      </p>
      ${ws.sensitive &&
      (() => {
        const isFreeEndpointId = (src) => {
          const ep = endpoints.find((e) => e.id === src);
          return !!ep && !!freeProviderForEndpoint(ep);
        };
        const sources = [
          ...new Set([
            ...ws.agents.flatMap((aid) => {
              const a = byId.get(aid);
              return a
                ? (a.cliChain?.length ? a.cliChain : [{ cli: a.preferredCli }]).map((c) => c.endpoint || c.cli)
                : [];
            }),
            ...(ws.allowedSources || []),
          ]),
        ].filter((src) => src && !isFreeEndpointId(src));
        const allowed = ws.allowedSources || [];
        return (
          sources.length > 0 &&
          html`<fieldset class="bare" aria-describedby="ws-allowed-hint">
            <legend>Also allowed here</legend>
            <p id="ws-allowed-hint" class="hint">
              Tick a source only if its provider may see this data. Models on this computer need no tick. Free cloud
              tiers never run in a sensitive workspace, even if listed.
            </p>
            ${sources.map(
              (src) =>
                html`<label class="check" key=${src}
                  ><input
                    type="checkbox"
                    checked=${allowed.includes(src)}
                    onChange=${(e) => {
                      const next = e.currentTarget.checked
                        ? [...new Set([...allowed, src])]
                        : allowed.filter((x) => x !== src);
                      setWs({ ...ws, allowedSources: next });
                      save({ allowedSources: next }, 'Saved.');
                    }}
                  />
                  ${src}</label
                >`
            )}
          </fieldset>`
        );
      })()}
    </section>

    <section class="panel danger" aria-labelledby="ws-del">
      <h2 id="ws-del">Delete workspace</h2>
      <p class="hint">Removes the workspace only. Its folders, files and agents stay.</p>
      ${asking
        ? html`<div class="wz-foot">
            <button class="btn" disabled=${deleting} onClick=${() => setAsking(false)}>Cancel</button>
            <button class="btn danger-btn" disabled=${deleting} onClick=${remove}>
              ${deleting ? 'Deleting…' : `Delete ${ws.name}`}
            </button>
          </div>`
        : html`<button class="btn" style="align-self:flex-start" onClick=${() => setAsking(true)}>
            Delete workspace…
          </button>`}
    </section>
  </main>`;
}
