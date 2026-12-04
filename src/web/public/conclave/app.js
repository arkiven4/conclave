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
import { BASE, currentPath, link, navigate, onNavigate } from './router.js';
import { Home } from './workspaces.js';
import { ChatPage, GlobalHeader, TeamBar } from './chat.js';
import { MeetingPage } from './meeting.js';
import { AssistantPage } from './assistant.js';
import { SupportPage } from './support.js';
import { connectEvents } from './events.js';
import { startNotifications } from './notify.js';
import {
  ActivityPage,
  AgentsPage,
  ComputersPage,
  LearningPage,
  SessionsPage,
  SettingsPage,
  SkillsPage,
  TaskBoardPage,
  UsagePage,
} from './pages.js';

export { currentPath, navigate };

// ---------------------------------------------------------------- live events

function useEvents(enabled) {
  const [state, setState] = useState('connecting');
  useEffect(() => (enabled ? connectEvents(setState) : undefined), [enabled]);
  return state;
}

// ---------------------------------------------------------------- screens

function Brand() {
  return html`<p class="brand"><img src="conclave/logo.png" alt="" width="32" height="32" />Con<span>clave</span></p>`;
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
    if (!login.ok) return navigate('/login?created=1', true);
    onDone(login.json.data);
  }

  return html`<div class="center">
    <form class="card auth-card" onSubmit=${submit} aria-labelledby="sa-h">
      <div class="auth-head">
        <${Brand} />
        <h1 id="sa-h" class="auth-title">Create the admin account</h1>
        <p class="lead">First run. The setup code is printed in the terminal where the Conclave server started.</p>
      </div>
      ${err && html`<p class="error" role="alert">${err}</p>`}
      <div class="field">
        <label for="sa-code">Setup code</label>
        <input
          id="sa-code"
          value=${form.code}
          onInput=${set('code')}
          autocomplete="one-time-code"
          autocapitalize="characters"
          required
        />
      </div>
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
      <div class="field">
        <label for="sa-confirm">Password again</label>
        <input
          id="sa-confirm"
          type="password"
          value=${form.confirm}
          onInput=${set('confirm')}
          autocomplete="new-password"
          required
        />
      </div>
      <button class="btn primary auth-submit" disabled=${busy}>${busy ? 'Creating…' : 'Create admin'}</button>
    </form>
  </div>`;
}

function Login({ onDone }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sso, setSso] = useState(null);
  const created = new URLSearchParams(location.search).get('created') === '1';

  useEffect(() => {
    api('api/auth/sso/status').then((r) => {
      if (r.ok && r.json?.data) setSso(r.json.data);
    });
  }, []);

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
    <form class="card auth-card" onSubmit=${submit} aria-labelledby="li-h">
      <div class="auth-head">
        <${Brand} />
        <h1 id="li-h" class="auth-title">Sign in</h1>
        <p class="lead">Your distributed multi-agent workspace.</p>
      </div>
      ${created && html`<p class="ok" role="status">Admin account created. Sign in with your new credentials.</p>`}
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
      <button class="btn primary auth-submit" disabled=${busy}>${busy ? 'Signing in…' : 'Sign in'}</button>
      ${sso?.enabled &&
      html`<a class="btn auth-submit" href="api/auth/sso/login">Sign in with ${sso.providerName || 'SSO'}</a>`}
      <p class="auth-foot">Self-hosted · Private instance</p>
    </form>
  </div>`;
}

// ---------------------------------------------------------------- app + gate

/** Where the gate sends a visitor. Pure, so tests can pin it. */
export function routeFor(path, { needsAdmin, me, setupDone, profile }) {
  if (needsAdmin) return path === '/setup/admin' ? null : '/setup/admin';
  if (!me) return path === '/login' ? null : '/login';
  const admin = me.role === 'admin';
  if (admin && !setupDone) return path === '/setup' ? null : '/setup';
  if (!profile) return path === '/setup/profile' ? null : '/setup/profile';
  if (admin && path === '/setup') return null;
  if (path === '/' || path === '/login' || path.startsWith('/setup')) return '/home';
  return null;
}

function App() {
  const [, tick] = useState(0);
  const [boot, setBoot] = useState(null); // { needsAdmin, me }
  onNavigate(() => tick((n) => n + 1));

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
  const meId = boot?.me?.username;
  useEffect(() => (meId ? startNotifications(meId) : undefined), [meId]);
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
    const nextBoot = {
      needsAdmin: false,
      setupDone: !!st.json?.data?.setupDone,
      me,
      profile: prof.ok ? prof.json.data.profile : null,
    };
    setBoot(nextBoot);
    navigate(routeFor('/home', nextBoot) || '/home', true);
  };
  if (path === '/setup/admin') return html`<${SetupAdmin} onDone=${signedIn} />`;
  if (path === '/login') return html`<${Login} onDone=${signedIn} />`;

  async function logout() {
    await api('api/conclave/logout', { method: 'POST', body: {} });
    setBoot({ needsAdmin: false, me: null, setupDone: boot.setupDone, profile: null });
    navigate('/login', true);
  }

  const profile = boot.profile;
  const shell = {
    profile,
    avatarUrl: profile ? avatarUrl(profile.avatar.style, profile.avatar.seed) : '',
    live,
    onLogout: logout,
  };
  let page;
  if (path.startsWith('/w/')) {
    // /w/<id> chat (#general), /w/<id>/c/<channel> a channel or DM, /w/<id>/settings the overview,
    // /w/<id>/m/<meeting> a meeting room.
    const [wid, kind, ch] = path.slice(3).split('/').map(decodeURIComponent);
    page =
      kind === 'm' && ch && (ch !== 'demo' || boot.me.role === 'admin')
        ? html`<${MeetingPage} key=${`${wid}/${ch}`} id=${wid} mid=${ch} language=${profile.language} />`
        : null;
    // The chat brings its own global header and workspace bar, so it skips the top bar.
    if (!page)
      return html`<${ChatPage}
        key=${wid}
        id=${wid}
        channel=${kind === 'c' && ch ? ch : 'general'}
        view=${kind === 'settings' ? 'settings' : undefined}
        me=${boot.me}
        shell=${shell}
      />`;
  } else if (path === '/setup')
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
  else if (path === '/assistant') page = html`<${AssistantPage} />`;
  else if (path === '/support') page = html`<${SupportPage} />`;
  else if (path === '/activity') page = html`<${ActivityPage} />`;
  else if (path === '/tasks') page = html`<${TaskBoardPage} />`;
  else if (path === '/agents') page = html`<${AgentsPage} />`;
  else if (path.startsWith('/agents/') && path.endsWith('/look'))
    page = html`<${AgentsPage} id=${decodeURIComponent(path.slice(8, -5))} tab="Appearance" />`;
  else if (path.startsWith('/agents/')) page = html`<${AgentsPage} id=${decodeURIComponent(path.slice(8))} />`;
  else if (path === '/skills') page = html`<${SkillsPage} />`;
  else if (path === '/learning') page = html`<${LearningPage} />`;
  else if (path === '/usage') page = html`<${UsagePage} />`;
  else if (path === '/sessions') page = html`<${SessionsPage} />`;
  else if (path === '/computers') page = html`<${ComputersPage} />`;
  else if (path === '/settings') page = html`<${SettingsPage} me=${boot.me} />`;
  else page = html`<${Home} />`;
  // Every other signed-in page sits in the same frame as the chat: global header, workspace bar (not while
  // setting up), and a white page that scrolls on its own.
  const wid = path.startsWith('/w/') ? decodeURIComponent(path.slice(3).split('/')[0]) : null;
  return html`<div class="ws-shell">
    <${GlobalHeader} me=${boot.me} shell=${shell} />
    <div class="ws-body">
      ${!path.startsWith('/setup') && html`<${TeamBar} id=${wid} path=${path} />`}
      <div class="ws-page">${page}</div>
    </div>
  </div>`;
}

if (document.getElementById('app')) render(html`<${App} />`, document.getElementById('app'));
