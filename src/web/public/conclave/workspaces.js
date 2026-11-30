/**
 * @fileoverview Conclave Home (workspace picker + create) and the workspace overview (BRAINSTORM L
 * step 3, M). The workspace's chat is chat.js. All server text renders as text, never HTML.
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { BASE, link, navigate } from './router.js';
import { AVATAR_STYLES, avatarUrl } from './wizard.js';

/** An agent's avatar: its saved `style:seed`, else a notionists face from its name. */
export function agentAvatar(a) {
  const [style, ...rest] = String(a.avatar || '').split(':');
  return AVATAR_STYLES.includes(style) && rest.length
    ? avatarUrl(style, rest.join(':'))
    : avatarUrl('notionists', a.name);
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
  const [d, setD] = useState({ agents: [], cases: [], org: { nodes: {} }, ready: false });
  useEffect(() => {
    Promise.all([api('api/agents'), api('api/cases'), api('api/org')]).then(([a, c, o]) =>
      setD({
        agents: a.ok ? list(a) : [],
        cases: c.ok ? list(c) : [],
        org: o.ok ? o.json.data : { nodes: {} },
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

// ---------------------------------------------------------------- create

/** Suggested lead: whoever leads in the company org (under the human, with people under them). */
export function suggestLead(agents, org) {
  const n = org?.nodes || {};
  return (agents.find((a) => n[a.id]?.reportsTo === 'human' && n[a.id]?.canDelegateTo?.length) ?? agents[0])?.id ?? '';
}

function NewWorkspace({ agents, cases, org, onCancel }) {
  const lead0 = suggestLead(agents, org);
  const [f, setF] = useState({
    name: '',
    folder: 'new',
    caseName: cases[0]?.name ?? '',
    lead: lead0,
    picked: agents.map((a) => a.id),
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.currentTarget.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    let caseName = f.caseName;
    if (f.folder === 'new') {
      caseName = caseSlug(f.name.trim());
      const c = await api('api/cases', { method: 'POST', body: { name: caseName } });
      if (!c.ok) {
        setBusy(false);
        return setErr(errorText(c, 'Could not create the folder.'));
      }
    }
    const team = f.lead ? [...new Set([f.lead, ...f.picked])] : f.picked;
    const r = await api('api/workspaces', {
      method: 'POST',
      body: { name: f.name.trim(), caseName, ...(f.lead ? { lead: f.lead } : {}), agents: team },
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
          disabled=${cases.length === 0}
          onChange=${set('folder')}
        />
        A folder you already have</label
      >
      ${f.folder === 'existing' &&
      html`<div class="field">
        <label for="nw-case">Folder</label>
        <select id="nw-case" value=${f.caseName} onChange=${set('caseName')}>
          ${cases.map((c) => html`<option value=${c.name}>${c.name} · ${c.path}</option>`)}
        </select>
      </div>`}
    </fieldset>
    <div class="field">
      <label for="nw-lead">Workspace lead</label>
      <select id="nw-lead" value=${f.lead} onChange=${set('lead')} aria-describedby="nw-lead-hint">
        <option value="">No lead yet</option>
        ${agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}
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
      <button class="btn primary" disabled=${busy}>${busy ? 'Creating…' : 'Create workspace'}</button>
    </div>
  </form>`;
}

// ---------------------------------------------------------------- home

export function Home() {
  const { agents, cases, org, ready } = useData();
  const [list_, setList] = useState(null);
  const [err, setErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [member, setMember] = useState(null);
  useEffect(() => {
    api('api/member').then((r) => r.ok && setMember(r.json.data));
    api('api/workspaces').then((r) =>
      r.ok ? setList(r.json.data) : setErr(errorText(r, 'Could not load workspaces.'))
    );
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
  return html`<main class="page">
    <h1>Workspaces</h1>
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${(list_ === null || !ready) && !err && html`<p class="lead">Loading…</p>`}
    ${list_ &&
    ready &&
    (creating || list_.length === 0
      ? html`<${NewWorkspace}
          agents=${agents}
          cases=${cases}
          org=${org}
          onCancel=${list_.length ? () => setCreating(false) : null}
        />`
      : html`<button class="btn primary create-ws" onClick=${() => setCreating(true)}>
          + Create a new workspace
        </button>`)}
    ${list_ &&
    list_.length > 0 &&
    html`<h2 class="sub">or open an existing workspace</h2>
      <ul class="list">
        ${list_.map((w) => {
          const lead = byId.get(w.lead);
          return html`<li key=${w.id}>
            <a
              class="row ws-row"
              href=${BASE + 'w/' + encodeURIComponent(w.id)}
              onClick=${link('/w/' + encodeURIComponent(w.id))}
            >
              <span class="ws-icon" aria-hidden="true">${w.name.slice(0, 1).toUpperCase()}</span>
              <span class="grow">
                <span class="name">${w.name}</span>
                <span class="meta block"
                  >${w.agents.length} agent${w.agents.length === 1 ? '' : 's'}${lead ? ` · led by ${lead.name}` : ''} ·
                  ${pathOf(w.caseName) || w.caseName}</span
                >
              </span>
              ${lead && html`<img class="av" src=${agentAvatar(lead)} alt="" width="32" height="32" />`}
              <span aria-hidden="true">→</span>
            </a>
          </li>`;
        })}
      </ul>`}
  </main>`;
}

// ---------------------------------------------------------------- workspace overview

export function WorkspacePage({ id }) {
  const { agents, cases } = useData();
  const [ws, setWs] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [folder, setFolder] = useState({ path: '', access: 'read' });
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    setWs(null);
    api('api/workspaces/' + encodeURIComponent(id)).then((r) =>
      r.ok ? setWs(r.json.data) : setErr(errorText(r, 'Workspace not found.'))
    );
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
  async function remove() {
    const r = await api('api/workspaces/' + encodeURIComponent(id), { method: 'DELETE' });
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
  return html`<main class="page stack">
    <a href=${`${BASE}w/${encodeURIComponent(ws.id)}`} onClick=${link(`/w/${encodeURIComponent(ws.id)}`)} class="back"
      >← Back to the chat</a
    >
    <h1>${ws.name} · settings</h1>
    <p class="lead">
      ${ws.host === 'local' ? 'On this computer' : `On ${ws.host}`} · main folder
      <code>${main?.path || ws.caseName}</code>
    </p>
    ${err && html`<p class="error" role="alert">${err}</p>`} ${msg && html`<p class="ok" role="status">${msg}</p>`}

    <section class="panel" aria-labelledby="ws-team">
      <h2 id="ws-team">Team</h2>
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
          ${agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}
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
      <ul class="list org" aria-label="Who reports to whom">
        ${ws.agents.map((aid) => {
          const a = byId.get(aid);
          const to = ws.org.nodes[aid]?.reportsTo;
          return html`<li key=${aid} class="row">
            ${a && html`<img class="av" src=${agentAvatar(a)} alt="" width="32" height="32" />`}
            <span class="name">${a?.name ?? aid}</span>
            <span class="meta">reports to ${to === 'human' || !to ? 'you' : (byId.get(to)?.name ?? to)}</span>
          </li>`;
        })}
      </ul>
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
        Every other agent runs only on options that cost nothing: free OpenRouter or OpenCode models, a model on this
        computer, or a coding agent you mark below. An agent with none of these in its CLI list is not started, and the
        chat says why. Sessions already running keep their coding agent until they end.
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

    <section class="panel" aria-labelledby="ws-folders">
      <h2 id="ws-folders">More folders</h2>
      <p class="hint">
        Agents of this workspace may also read these. "Read only" is enforced where the coding agent supports a deny
        rule; elsewhere it is a request in the agent's instructions, not a sandbox.
      </p>
      ${ws.folders.length > 0 &&
      html`<ul class="list">
        ${ws.folders.map(
          (f, i) =>
            html`<li key=${f.path} class="row">
              <code class="grow">${f.path}</code>
              <span class="badge">${f.access === 'edit' ? 'Editable' : 'Read only'}</span>
              <button
                class="btn"
                aria-label=${'Remove ' + f.path}
                onClick=${() => save({ folders: ws.folders.filter((_, j) => j !== i) }, 'Folder removed.')}
              >
                Remove
              </button>
            </li>`
        )}
      </ul>`}
      <form
        class="folder-add"
        onSubmit=${(e) => {
          e.preventDefault();
          save({ folders: [...ws.folders, { path: folder.path.trim(), access: folder.access }] }, 'Folder added.').then(
            () => setFolder({ path: '', access: 'read' })
          );
        }}
      >
        <div class="field grow">
          <label for="wf-path">Folder path</label>
          <input
            id="wf-path"
            value=${folder.path}
            onInput=${(e) => setFolder({ ...folder, path: e.currentTarget.value })}
            placeholder="/home/you/data"
            required
          />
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
        <button class="btn">Add folder</button>
      </form>
    </section>

    <section class="panel danger" aria-labelledby="ws-del">
      <h2 id="ws-del">Delete workspace</h2>
      <p class="hint">Removes the workspace only. Its folders, files and agents stay.</p>
      ${asking
        ? html`<div class="wz-foot">
            <button class="btn" onClick=${() => setAsking(false)}>Cancel</button>
            <button class="btn danger-btn" onClick=${remove}>Delete ${ws.name}</button>
          </div>`
        : html`<button class="btn" style="align-self:flex-start" onClick=${() => setAsking(true)}>
            Delete workspace…
          </button>`}
    </section>
  </main>`;
}
