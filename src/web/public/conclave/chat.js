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

function Message({ m, agents, onThread, inThread }) {
  return html`<li class=${'msg ' + m.author.kind} key=${m.id}>
    <${Avatar} author=${m.author} agents=${agents} />
    <div class="msg-main">
      <div class="msg-head">
        <span class="msg-who">${m.author.name}</span>
        ${m.author.kind === 'agent' && html`<span class="badge">agent</span>`}
        <time datetime=${new Date(m.ts).toISOString()} title=${new Date(m.ts).toLocaleString()}>${time(m.ts)}</time>
      </div>
      <${Body} text=${m.text} agents=${agents} />
      ${!inThread &&
      html`<button class="msg-replies" onClick=${() => onThread(m.id)}>
        ${m.replies ? `${m.replies.count} ${m.replies.count === 1 ? 'reply' : 'replies'}` : 'Reply'}
      </button>`}
    </div>
  </li>`;
}

function MessageList({ messages, agents, onThread, inThread, label }) {
  const end = useRef(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [messages.length]);
  let lastDay = '';
  return html`<ol class="msgs" aria-label=${label}>
    ${messages.map((m) => {
      const d = day(m.ts);
      const sep = d !== lastDay ? html`<li class="day" role="separator">${d}</li>` : null;
      lastDay = d;
      return html`${sep}<${Message} m=${m} agents=${agents} onThread=${onThread} inThread=${inThread} />`;
    })}
    <li ref=${end} class="end" aria-hidden="true"></li>
  </ol>`;
}

function Composer({ placeholder, onSend, id }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function send() {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setErr('');
    const r = await onSend(t);
    setBusy(false);
    if (r.ok) setText('');
    else setErr(errorText(r, 'Could not send.'));
  }
  return html`<form
    class="composer"
    onSubmit=${(e) => {
      e.preventDefault();
      send();
    }}
  >
    <label class="sr-only" for=${id}>${placeholder}</label>
    <textarea
      id=${id}
      rows="2"
      placeholder=${placeholder}
      value=${text}
      maxlength="8000"
      onInput=${(e) => setText(e.currentTarget.value)}
      onKeyDown=${(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          send();
        }
      }}
    ></textarea>
    <button class="btn primary" disabled=${busy || !text.trim()}>Send</button>
    ${err && html`<p class="error" role="alert">${err}</p>`}
  </form>`;
}

export function ChatPage({ id, channel }) {
  const [ws, setWs] = useState(null);
  const [lists, setLists] = useState({ channels: [], dms: [] });
  const [agents, setAgents] = useState(new Map());
  const [msgs, setMsgs] = useState({ messages: [], more: false, loaded: false });
  const [thread, setThread] = useState(null); // root id
  const [threadMsgs, setThreadMsgs] = useState([]);
  const [unread, setUnread] = useState({});
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [newCh, setNewCh] = useState('');
  const [menu, setMenu] = useState(false);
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

  return html`<div class=${'chat' + (thread ? ' with-thread' : '') + (menu ? ' menu-open' : '')}>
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
            label=${'Messages in ' + title}
          />`}
      <${Composer}
        id="compose-main"
        placeholder=${dm ? `Message ${dm.name}` : `Message #${channel}`}
        onSend=${(text) => post({ text })}
      />
    </main>

    ${thread &&
    html`<aside class="chat-thread" aria-labelledby="th-title">
      <header class="chat-head">
        <h2 id="th-title">Thread</h2>
        <span class="spacer"></span>
        <button class="btn" onClick=${() => setThread(null)} aria-label="Close thread">Close</button>
      </header>
      <${MessageList} messages=${threadMsgs} agents=${agents} inThread=${true} label="Thread messages" />
      <${Composer} id="compose-thread" placeholder="Reply…" onSend=${(text) => post({ text, thread })} />
    </aside>`}
  </div>`;
}
