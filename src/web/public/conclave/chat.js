/**
 * @fileoverview Conclave workspace chat (BRAINSTORM K, L step 4): channels and DMs on the left, the
 * channel in the middle, a thread on the right. Live through the `chat:message` event. Every message
 * is rendered as text (htm escapes it), never HTML: agents write it, and agents read web pages.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { subscribe } from './events.js';
import { BASE, link } from './router.js';
import { agentAvatar } from './workspaces.js';
import { AgentPanel } from './agent-panel.js';
import { NewMeeting } from './meeting.js';

const enc = encodeURIComponent;
const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (ts) => new Date(ts).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });

function Avatar({ author, agents }) {
  if (author.kind === 'agent') {
    const a = agents.get(author.id) ?? { name: author.name };
    return html`<img class="av" src=${agentAvatar(a)} alt="" width="36" height="36" />`;
  }
  const letter = author.kind === 'system' ? '!' : (author.name || '?').slice(0, 1).toUpperCase();
  return html`<span class=${'av letter ' + author.kind} aria-hidden="true">${letter}</span>`;
}

/** Text with @mentions of workspace agents marked; everything stays text. */
function Body({ text, agents }) {
  const parts = text.split(/(@[\w-]{1,40})/g);
  return html`<div class="msg-text">
    ${parts.map((p) => {
      const t = p.startsWith('@') ? p.slice(1).toLowerCase() : null;
      const hit = t && [...agents.values()].some((a) => a.id === t || a.name.toLowerCase() === t);
      return hit ? html`<span class="mention">${p}</span>` : p;
    })}
  </div>`;
}

function Message({ m, agents, onThread, inThread, wsId, onAgent }) {
  return html`<li class=${'msg ' + m.author.kind} key=${m.id}>
    <${Avatar} author=${m.author} agents=${agents} />
    <div class="msg-main">
      <div class="msg-head">
        ${m.author.kind === 'agent' && onAgent
          ? html`<button class="msg-who link" onClick=${() => onAgent(m.author.id)}>${m.author.name}</button>`
          : html`<span class="msg-who">${m.author.name}</span>`}
        ${m.author.kind === 'agent' && html`<span class="badge">agent</span>`}
        <time datetime=${new Date(m.ts).toISOString()} title=${new Date(m.ts).toLocaleString()}>${time(m.ts)}</time>
      </div>
      ${m.text && html`<${Body} text=${m.text} agents=${agents} />`}
      ${m.files?.length > 0 && html`<${Files} files=${m.files} wsId=${wsId} />`}
      ${!inThread &&
      html`<button class="msg-replies" onClick=${() => onThread(m.id)}>
        ${m.replies ? `${m.replies.count} ${m.replies.count === 1 ? 'reply' : 'replies'}` : 'Reply'}
      </button>`}
    </div>
  </li>`;
}

function MessageList({ messages, agents, onThread, inThread, label, wsId, onAgent }) {
  const end = useRef(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [messages.length]);
  let lastDay = '';
  return html`<ol class="msgs" aria-label=${label}>
    ${messages.map((m) => {
      const d = day(m.ts);
      const sep = d !== lastDay ? html`<li class="day" role="separator">${d}</li>` : null;
      lastDay = d;
      return html`${sep}<${Message}
          m=${m}
          agents=${agents}
          onThread=${onThread}
          inThread=${inThread}
          wsId=${wsId}
          onAgent=${onAgent}
        />`;
    })}
    <li ref=${end} class="end" aria-hidden="true"></li>
  </ol>`;
}

function Composer({ placeholder, onSend, id, wsId }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]); // { name, label, uploading?, error? }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const picker = useRef(null);
  const ready = files.filter((f) => f.name && !f.error);
  const uploading = files.some((f) => f.uploading);

  async function upload(list) {
    for (const file of list) {
      const key = Math.random().toString(36).slice(2);
      setFiles((fs) => [...fs, { key, label: file.name, uploading: true }]);
      const form = new FormData();
      form.append('file', file);
      const r = await fetch(`api/workspaces/${enc(wsId)}/files`, {
        method: 'POST',
        body: form,
        headers: { 'x-conclave-login': '1' },
      });
      const json = await r.json().catch(() => ({}));
      setFiles((fs) =>
        fs.map((f) =>
          f.key !== key
            ? f
            : r.ok
              ? { ...f, uploading: false, name: json.data.name }
              : { ...f, uploading: false, error: json.error || 'Upload failed' }
        )
      );
    }
  }
  async function send() {
    const t = text.trim();
    if ((!t && !ready.length) || busy || uploading) return;
    setBusy(true);
    setErr('');
    const r = await onSend(
      t,
      ready.map((f) => f.name)
    );
    setBusy(false);
    if (r.ok) {
      setText('');
      setFiles([]);
    } else setErr(errorText(r, 'Could not send.'));
  }
  return html`<form
    class="composer"
    onSubmit=${(e) => {
      e.preventDefault();
      send();
    }}
    onDragOver=${(e) => e.preventDefault()}
    onDrop=${(e) => {
      e.preventDefault();
      if (e.dataTransfer?.files?.length) upload([...e.dataTransfer.files]);
    }}
  >
    ${files.length > 0 &&
    html`<ul class="chips" aria-label="Attached files">
      ${files.map(
        (f) =>
          html`<li key=${f.key} class=${'chip' + (f.error ? ' bad' : '')}>
            <span>${f.label}${f.uploading ? ' (uploading…)' : f.error ? `: ${f.error}` : ''}</span>
            <button
              type="button"
              aria-label=${'Remove ' + f.label}
              onClick=${() => setFiles((fs) => fs.filter((x) => x.key !== f.key))}
            >
              ×
            </button>
          </li>`
      )}
    </ul>`}
    <label class="sr-only" for=${id}>${placeholder}</label>
    <textarea
      id=${id}
      rows="2"
      placeholder=${placeholder}
      value=${text}
      maxlength="8000"
      onInput=${(e) => setText(e.currentTarget.value)}
      onPaste=${(e) => {
        const pasted = [...(e.clipboardData?.files ?? [])];
        if (pasted.length) {
          e.preventDefault();
          upload(pasted);
        }
      }}
      onKeyDown=${(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          send();
        }
      }}
    ></textarea>
    <input
      ref=${picker}
      type="file"
      multiple
      hidden
      accept="image/png,image/jpeg,image/gif,image/webp,.pdf,.docx,.pptx,.xlsx,.zip,.txt,.md,.csv,.tsv,.json,.log,.yaml,.yml,.xml"
      onChange=${(e) => {
        upload([...e.currentTarget.files]);
        e.currentTarget.value = '';
      }}
    />
    <button type="button" class="btn" onClick=${() => picker.current.click()}>Attach</button>
    <button class="btn primary" disabled=${busy || uploading || (!text.trim() && !ready.length)}>Send</button>
    ${err && html`<p class="error" role="alert">${err}</p>`}
  </form>`;
}

function Files({ files, wsId }) {
  return html`<ul class="msg-files">
    ${files.map((f) => {
      const stored = f.path.split('/').pop();
      const url = `api/workspaces/${enc(wsId)}/files/${enc(stored)}`;
      return html`<li key=${f.path}>
        ${f.mime.startsWith('image/')
          ? html`<a href=${url} target="_blank" rel="noopener"><img src=${url} alt=${f.name} loading="lazy" /></a>`
          : html`<a href=${url} download=${f.name}>${f.name}</a>
              <span class="meta">${Math.max(1, Math.round(f.size / 1024))} KB</span>`}
      </li>`;
    })}
  </ul>`;
}

export function ChatPage({ id, channel }) {
  const [ws, setWs] = useState(null);
  const [lists, setLists] = useState({ channels: [], dms: [] });
  const [agents, setAgents] = useState(new Map());
  const [msgs, setMsgs] = useState({ messages: [], more: false, loaded: false });
  const [thread, setThreadRaw] = useState(null); // root id
  const [panel, setPanelRaw] = useState(null); // agent id
  // The right column holds a thread or an agent panel, never both.
  const setThread = (t) => {
    setPanelRaw(null);
    setThreadRaw(t);
  };
  const setPanel = (a) => {
    setThreadRaw(null);
    setPanelRaw(a);
  };
  const [threadMsgs, setThreadMsgs] = useState([]);
  const [unread, setUnread] = useState({});
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [newCh, setNewCh] = useState('');
  const [menu, setMenu] = useState(false);
  const [meetings, setMeetings] = useState([]);
  const [meetOpen, setMeetOpen] = useState(false);
  const base = `api/workspaces/${enc(id)}`;
  const chRef = useRef(channel);
  const threadRef = useRef(thread);
  chRef.current = channel;
  threadRef.current = thread;
  const listsRef = useRef(lists);
  listsRef.current = lists;

  useEffect(() => {
    Promise.all([api(base), api(base + '/channels'), api('api/agents')]).then(([w, c, a]) => {
      if (!w.ok) return setErr(errorText(w, 'Workspace not found.'));
      setWs(w.json.data);
      if (c.ok) setLists(c.json.data);
      const list = a.ok ? (Array.isArray(a.json) ? a.json : (a.json.data ?? [])) : [];
      setAgents(new Map(list.map((x) => [x.id, x])));
    });
  }, [id]);

  useEffect(() => {
    const load = () => api(`${base}/meetings`).then((r) => r.ok && setMeetings(r.json.data));
    load();
    return subscribe('agent:meeting', ({ meeting }) => meeting.workspace === id && load());
  }, [id]);

  useEffect(() => {
    setMsgs({ messages: [], more: false, loaded: false });
    setThread(null);
    setUnread((u) => ({ ...u, [channel]: 0 }));
    api(`${base}/channels/${enc(channel)}/messages?limit=50`).then((r) =>
      r.ok ? setMsgs({ ...r.json.data, loaded: true }) : setErr(errorText(r, 'Could not load messages.'))
    );
  }, [id, channel]);

  useEffect(() => {
    if (!thread) return setThreadMsgs([]);
    api(`${base}/channels/${enc(channel)}/messages?thread=${enc(thread)}`).then((r) =>
      r.ok ? setThreadMsgs(r.json.data.messages) : setErr(errorText(r, 'Could not load the thread.'))
    );
  }, [thread]);

  useEffect(
    () =>
      subscribe('chat:message', ({ workspace, message: m }) => {
        if (workspace !== id) return;
        const known = [...listsRef.current.channels, ...listsRef.current.dms].some((c) => c.id === m.channel);
        if (!known) api(base + '/channels').then((r) => r.ok && setLists(r.json.data)); // added in another tab
        if (m.channel !== chRef.current) {
          if (!m.thread) setUnread((u) => ({ ...u, [m.channel]: (u[m.channel] ?? 0) + 1 }));
          return;
        }
        const add = (list) => (list.some((x) => x.id === m.id) ? list : [...list, m]);
        if (!m.thread) setMsgs((s) => ({ ...s, messages: add(s.messages) }));
        else {
          setMsgs((s) => ({
            ...s,
            messages: s.messages.map((x) =>
              x.id !== m.thread
                ? x
                : {
                    ...x,
                    replies: {
                      count: (x.replies?.count ?? 0) + 1,
                      lastTs: m.ts,
                      authors: x.replies?.authors ?? [],
                    },
                  }
            ),
          }));
          if (threadRef.current === m.thread) setThreadMsgs(add);
        }
      }),
    [id]
  );

  async function older() {
    const first = msgs.messages[0];
    if (!first) return;
    const r = await api(`${base}/channels/${enc(channel)}/messages?limit=50&before=${first.ts}`);
    if (r.ok) setMsgs((s) => ({ ...s, messages: [...r.json.data.messages, ...s.messages], more: r.json.data.more }));
  }
  const post = (body) => api(`${base}/channels/${enc(channel)}/messages`, { method: 'POST', body });
  async function addChannel(e) {
    e.preventDefault();
    const r = await api(base + '/channels', { method: 'POST', body: { id: newCh.trim().toLowerCase() } });
    if (!r.ok) return setErr(errorText(r, 'Could not add the channel.'));
    setLists((l) => ({ ...l, channels: r.json.data }));
    setAdding(false);
    setNewCh('');
  }

  if (!ws)
    return html`<main class="page">
      ${err ? html`<p class="error" role="alert">${err}</p>` : html`<p class="lead">Loading…</p>`}
      <a class="btn" href=${BASE + 'home'} onClick=${link('/home')} style="align-self:flex-start">All workspaces</a>
    </main>`;

  const dm = lists.dms.find((d) => d.id === channel);
  const ch = lists.channels.find((c) => c.id === channel);
  const title = dm ? dm.name : `#${channel}`;
  const go = (c) => link(`/w/${enc(id)}/c/${enc(c)}`);
  const href = (c) => `${BASE}w/${enc(id)}/c/${enc(c)}`;
  const item = (c, label, extra) =>
    html`<li key=${c}>
      <a
        href=${href(c)}
        onClick=${(e) => {
          setMenu(false);
          go(c)(e);
        }}
        aria-current=${c === channel ? 'page' : undefined}
        class=${c === channel ? 'on' : ''}
      >
        ${extra}<span class="grow">${label}</span>
        ${unread[c] > 0 &&
        c !== channel &&
        html`<span class="count" aria-label=${unread[c] + ' new'}>${unread[c]}</span>`}
      </a>
    </li>`;

  return html`<div class=${'chat' + (thread || panel ? ' with-thread' : '') + (menu ? ' menu-open' : '')}>
    <nav class="chat-side" aria-label="Channels and direct messages">
      <div class="side-head">
        <a href=${BASE + 'home'} onClick=${link('/home')} class="back">← Workspaces</a>
        <strong>${ws.name}</strong>
        <a href=${`${BASE}w/${enc(id)}/settings`} onClick=${link(`/w/${enc(id)}/settings`)}>Settings</a>
      </div>
      <h2 class="side-label">Channels</h2>
      <ul class="side-list">
        ${lists.channels.map((c) => item(c.id, '# ' + c.id))}
      </ul>
      ${adding
        ? html`<form class="side-add" onSubmit=${addChannel}>
            <label class="sr-only" for="new-ch">New channel name</label>
            <input
              id="new-ch"
              value=${newCh}
              placeholder="design"
              pattern="[a-z0-9][a-z0-9\\-]{0,39}"
              title="Lowercase letters, digits and dashes"
              onInput=${(e) => setNewCh(e.currentTarget.value)}
              required
            />
            <button class="btn">Add</button>
          </form>`
        : html`<button class="side-btn" onClick=${() => setAdding(true)}>+ Add channel</button>`}
      <h2 class="side-label">Meetings</h2>
      <ul class="side-list">
        ${meetings.slice(0, 8).map(
          (mt) =>
            html`<li key=${mt.id}>
              <a href=${`${BASE}w/${enc(id)}/m/${enc(mt.id)}`} onClick=${link(`/w/${enc(id)}/m/${enc(mt.id)}`)}>
                ${['running', 'closing'].includes(mt.state) && html`<span class="live-dot" aria-label="live">●</span>`}
                <span class="grow">${mt.topic}</span>
                ${mt.state === 'paused' && html`<span class="meta">paused</span>`}
              </a>
            </li>`
        )}
      </ul>
      <h2 class="side-label">Direct messages</h2>
      <ul class="side-list">
        ${lists.dms.map((d) =>
          item(
            d.id,
            d.name,
            html`<img class="av tiny" src=${agentAvatar(agents.get(d.agentId) ?? d)} alt="" width="20" height="20" />`
          )
        )}
      </ul>
    </nav>

    <main class="chat-main" aria-labelledby="ch-title">
      <header class="chat-head">
        <button class="btn menu-btn" aria-expanded=${menu} onClick=${() => setMenu(!menu)}>Channels</button>
        <h1 id="ch-title">${title}</h1>
        <span class="meta">${dm ? 'Direct message' : (ch?.topic ?? '')}</span>
        <span class="spacer"></span>
        ${dm
          ? html`<button class="btn" onClick=${() => setPanel(dm.agentId)}>About ${dm.name}</button>`
          : ws.agents.length > 0 && html`<button class="btn" onClick=${() => setMeetOpen(true)}>Start meeting</button>`}
      </header>
      ${err && html`<p class="error" role="alert">${err}</p>`}
      ${msgs.more && html`<button class="btn older" onClick=${older}>Load older messages</button>`}
      ${msgs.loaded && msgs.messages.length === 0
        ? html`<p class="empty">
            ${dm
              ? `This is your direct message with ${dm.name}. Anything you write here goes to them.`
              : channel === 'tasks'
                ? 'Work agents hand to each other shows up here, one thread per task.'
                : `Write here to talk to the team. ${ws.lead ? 'Messages without a mention go to the lead; ' : ''}@mention an agent to ask them directly.`}
          </p>`
        : html`<${MessageList}
            messages=${msgs.messages}
            agents=${agents}
            onThread=${setThread}
            onAgent=${setPanel}
            wsId=${id}
            label=${'Messages in ' + title}
          />`}
      <${Composer}
        id="compose-main"
        placeholder=${dm ? `Message ${dm.name}` : `Message #${channel}`}
        wsId=${id}
        onSend=${(text, files) => post({ text, ...(files.length ? { files } : {}) })}
      />
    </main>

    ${meetOpen &&
    html`<${NewMeeting} ws=${ws} agents=${agents} channel=${channel} onClose=${() => setMeetOpen(false)} />`}
    ${panel &&
    html`<${AgentPanel} wsId=${id} ws=${ws} agentId=${panel} agents=${agents} onClose=${() => setPanel(null)} />`}
    ${thread &&
    html`<aside class="chat-thread" aria-labelledby="th-title">
      <header class="chat-head">
        <h2 id="th-title">Thread</h2>
        <span class="spacer"></span>
        <button class="btn" onClick=${() => setThread(null)} aria-label="Close thread">Close</button>
      </header>
      <${MessageList} messages=${threadMsgs} agents=${agents} inThread=${true} label="Thread messages" wsId=${id} />
      <${Composer}
        id="compose-thread"
        placeholder="Reply…"
        wsId=${id}
        onSend=${(text, files) => post({ text, thread, ...(files.length ? { files } : {}) })}
      />
    </aside>`}
  </div>`;
}
