/**
 * @fileoverview Conclave web UI shell (BRAINSTORM H, build step 1): router, auth gate, first-run
 * admin, login, home, SSE client. Preact + htm, vendored, no build step.
 *
 * Every URL is relative to <base href> so a reverse-proxy sub-path works. Every request sends
 * `x-conclave-login: 1`, which stops the server's Basic challenge from opening the browser's
 * own login dialog over ours. Server text is rendered as text (htm escapes), never as HTML.
 */
import { html, render, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, basic, errorText } from './api.js';
import { avatarUrl, ProfileStep, Wizard } from './wizard.js';

const BASE = new URL(document.baseURI).pathname; // always ends with '/'

/** App path ('/login') from the address bar, without the mount prefix. */
export function currentPath() {
  const p = location.pathname;
  return p.startsWith(BASE) ? '/' + p.slice(BASE.length) : p;
}

let rerender = () => {};
export function navigate(path, replace = false) {
  const url = BASE + path.replace(/^\//, '');
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  rerender();
}
window.addEventListener('popstate', () => rerender());

// ---------------------------------------------------------------- live events

function useEvents(enabled) {
  const [state, setState] = useState('connecting');
  useEffect(() => {
    if (!enabled) return undefined;
    let es;
    let retry;
    const open = () => {
      es = new EventSource('api/events');
      es.onopen = () => setState('live');
      es.onerror = () => {
        setState('offline');
        es.close();
        retry = setTimeout(open, 3000);
      };
    };
    open();
    return () => {
      clearTimeout(retry);
      es && es.close();
    };
  }, [enabled]);
  return state;
}

// ---------------------------------------------------------------- screens

function Brand() {
  return html`<p class="brand">Con<span>clave</span></p>`;
}

function SetupAdmin({ onDone }) {
  const [form, setForm] = useState({ code: '', username: '', password: '', confirm: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.currentTarget.value });

  async function submit(e) {
    e.preventDefault();
    if (form.password !== form.confirm) return setErr('The two passwords are not the same.');
    setBusy(true);
    setErr('');
    const r = await api('api/conclave/setup-admin', {
      method: 'POST',
      body: { code: form.code, username: form.username, password: form.password },
    });
    if (!r.ok) {
      setBusy(false);
      return setErr(errorText(r, 'Could not create the admin.'));
    }
    const login = await api('api/me', { headers: { Authorization: basic(r.json.data.username, form.password) } });
    setBusy(false);
    if (!login.ok) return navigate('/login', true);
    onDone(login.json.data);
  }

  return html`<div class="center">
    <form class="card" onSubmit=${submit} aria-labelledby="sa-h">
      <${Brand} />
      <h1 id="sa-h" class="lead" style="color:var(--text);font-size:20px;font-weight:600">Create the admin account</h1>
      <p class="lead">First run. The setup code is printed in the terminal where the Conclave server started.</p>
      ${err && html`<p class="error" role="alert">${err}</p>`}
      <label class="field"
        >Setup code
        <input
          value=${form.code}
          onInput=${set('code')}
          autocomplete="one-time-code"
          autocapitalize="characters"
          required
      /></label>
      <div class="field">
        <label for="sa-user">Username</label>
        <input
          id="sa-user"
          value=${form.username}
          onInput=${set('username')}
          autocomplete="username"
          autocapitalize="none"
          aria-describedby="sa-user-hint"
          required
        />
        <span id="sa-user-hint" class="hint">Lowercase letters, digits, - or _.</span>
      </div>
      <div class="field">
        <label for="sa-pass">Password</label>
        <input
          id="sa-pass"
          type="password"
          value=${form.password}
          onInput=${set('password')}
          autocomplete="new-password"
          minlength="10"
          aria-describedby="sa-pass-hint"
          required
        />
        <span id="sa-pass-hint" class="hint">At least 10 characters.</span>
      </div>
      <label class="field"
        >Password again
        <input type="password" value=${form.confirm} onInput=${set('confirm')} autocomplete="new-password" required
      /></label>
      <button class="btn primary" disabled=${busy}>${busy ? 'Creating…' : 'Create admin'}</button>
    </form>
  </div>`;
}

function Login({ onDone }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const r = await api('api/me', { headers: { Authorization: basic(username.trim(), password) } });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r, 'Wrong username or password.'));
    onDone(r.json.data);
  }

  return html`<div class="center">
    <form class="card" onSubmit=${submit} aria-labelledby="li-h">
      <${Brand} />
      <h1 id="li-h" class="lead" style="color:var(--text);font-size:20px;font-weight:600">Sign in</h1>
      ${err && html`<p class="error" role="alert">${err}</p>`}
      <label class="field"
        >Username
        <input
          value=${username}
          onInput=${(e) => setUsername(e.currentTarget.value)}
          autocomplete="username"
          autocapitalize="none"
          required
      /></label>
      <label class="field"
        >Password
        <input
          type="password"
          value=${password}
          onInput=${(e) => setPassword(e.currentTarget.value)}
          autocomplete="current-password"
          required
      /></label>
      <button class="btn primary" disabled=${busy}>${busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </div>`;
}

function TopBar({ me, profile, live, onLogout }) {
  const label = { live: 'Connected', offline: 'Reconnecting', connecting: 'Connecting' }[live];
  return html`<header class="top">
    <a href=${BASE + 'home'} onClick=${link('/home')} style="text-decoration:none;color:inherit"><${Brand} /></a>
    <span class="spacer"></span>
    <span class="who" role="status"
      ><span class=${'dot ' + (live === 'live' ? 'on' : live === 'offline' ? 'off' : '')}></span> ${label}</span
    >
    <span class="who me">
      ${profile &&
      html`<img
        class="av"
        src=${avatarUrl(profile.avatar.style, profile.avatar.seed)}
        alt=""
        width="32"
        height="32"
      />`}
      ${profile?.displayName || me.username}${me.role === 'admin' ? ' · admin' : ''}
    </span>
    <a class="btn" href=${BASE + 'classic/'}>Classic view</a>
    <button class="btn" onClick=${onLogout}>Sign out</button>
  </header>`;
}

function link(path) {
  return (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  };
}

function Home() {
  const [cases, setCases] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api('api/cases').then((r) => {
      if (!r.ok) return setErr(errorText(r, 'Could not load workspaces.'));
      setCases(Array.isArray(r.json) ? r.json : (r.json?.data ?? []));
    });
  }, []);
  return html`<main class="page">
    <h1>Choose a workspace</h1>
    <p class="lead">
      Each workspace is a project folder with its own agents, channels and meetings. Creating one comes in the next
      build step.
    </p>
    ${err && html`<p class="error" role="alert">${err}</p>`}
    ${cases === null && !err && html`<p class="lead">Loading…</p>`}
    ${cases && cases.length === 0 && html`<p class="lead">No workspaces yet.</p>`}
    ${cases &&
    html`<ul class="list">
      ${cases.map(
        (c) =>
          html`<li key=${c.name}>
            <a
              class="row"
              href=${BASE + 'w/' + encodeURIComponent(c.name)}
              onClick=${link('/w/' + encodeURIComponent(c.name))}
            >
              <span class="name">${c.name}</span><span class="meta">${c.path}</span><span aria-hidden="true">→</span>
            </a>
          </li>`
      )}
    </ul>`}
  </main>`;
}

function Workspace({ name }) {
  return html`<main class="page">
    <h1>${name}</h1>
    <p class="lead">
      Channels, direct messages and meetings arrive in build step 4. For now, open this folder in the
      <a href=${BASE + 'classic/'}>classic view</a>.
    </p>
    <a class="btn" href=${BASE + 'home'} onClick=${link('/home')} style="align-self:flex-start">All workspaces</a>
  </main>`;
}

// ---------------------------------------------------------------- app + gate

/** Where the gate sends a visitor. Pure, so tests can pin it. */
export function routeFor(path, { needsAdmin, me, setupDone, profile }) {
  if (needsAdmin) return path === '/setup/admin' ? null : '/setup/admin';
  if (!me) return path === '/login' ? null : '/login';
  const admin = me.role === 'admin';
  if (admin && !setupDone) return path === '/setup' ? null : '/setup';
  if (!profile) return path === '/setup/profile' ? null : '/setup/profile';
  if (path === '/' || path === '/login' || path.startsWith('/setup')) return '/home';
  return null;
}

function App() {
  const [, tick] = useState(0);
  const [boot, setBoot] = useState(null); // { needsAdmin, me }
  rerender = () => tick((n) => n + 1);

  useEffect(() => {
    (async () => {
      const st = await api('api/conclave/state');
      const needsAdmin = !!st.json?.data?.needsAdmin;
      const me = needsAdmin ? null : await api('api/me');
      const signed = me && me.ok ? me.json.data : null;
      const prof = signed ? await api('api/conclave/profile') : null;
      setBoot({
        needsAdmin,
        setupDone: !!st.json?.data?.setupDone,
        me: signed,
        profile: prof && prof.ok ? prof.json.data.profile : null,
      });
    })();
  }, []);

  const live = useEvents(!!boot?.me);
  if (!boot) return html`<p class="boot">Loading Conclave…</p>`;

  const path = currentPath();
  const go = routeFor(path, boot);
  if (go) {
    queueMicrotask(() => navigate(go, true));
    return html`<p class="boot">Loading Conclave…</p>`;
  }

  // A fresh sign-in re-reads state and profile through the gate.
  const signedIn = async (me) => {
    const st = await api('api/conclave/state');
    const prof = await api('api/conclave/profile');
    setBoot({
      needsAdmin: false,
      setupDone: !!st.json?.data?.setupDone,
      me,
      profile: prof.ok ? prof.json.data.profile : null,
    });
    navigate('/home', true);
  };
  if (path === '/setup/admin') return html`<${SetupAdmin} onDone=${signedIn} />`;
  if (path === '/login') return html`<${Login} onDone=${signedIn} />`;

  async function logout() {
    await api('api/conclave/logout', { method: 'POST', body: {} });
    setBoot({ needsAdmin: false, me: null, setupDone: boot.setupDone, profile: null });
    navigate('/login', true);
  }

  let page;
  if (path.startsWith('/w/')) page = html`<${Workspace} name=${decodeURIComponent(path.slice(3).split('/')[0])} />`;
  else if (path === '/setup')
    page = html`<${Wizard}
      me=${boot.me}
      onDone=${(profile) => {
        setBoot({ ...boot, setupDone: true, profile });
        navigate('/home', true);
      }}
    />`;
  else if (path === '/setup/profile')
    page = html`<main class="page">
      <h1>Your profile</h1>
      <p class="lead">Before you start: how should agents and other people see you?</p>
      <${ProfileStep}
        me=${boot.me}
        saveLabel="Save and continue"
        onSaved=${(profile) => {
          setBoot({ ...boot, profile });
          navigate('/home', true);
        }}
      />
    </main>`;
  else page = html`<${Home} />`;
  return html`<${TopBar} me=${boot.me} profile=${boot.profile} live=${live} onLogout=${logout} />${page}`;
}

if (document.getElementById('app')) render(html`<${App} />`, document.getElementById('app'));
