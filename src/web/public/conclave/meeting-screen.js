import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { agentAvatar } from './workspaces.js';
import { parseTestOutput, parseUnifiedDiff, screenCandidate, screenDelay, screenKey } from './meeting-screen-logic.js';

const labels = { live: 'Live terminal', terminal: 'Terminal', editor: 'Editor', tests: 'Test run', tasks: 'Tasks' };

export function useSharedScreen(meeting, feed, live, visible) {
  const [pin, setPin] = useState(null);
  const [automatic, setAutomatic] = useState({ view: null, since: 0 });
  const participants = meeting?.participants;
  const open = !!meeting && meeting.state !== 'ended';
  const shared = meeting?.shared;
  const session = shared && live[shared]?.sessionId;
  const valid = (view) =>
    !view?.agent ||
    (participants?.includes(view.agent) &&
      (!live[view.agent]?.sessionId || live[view.agent].sessionId === view.session));
  const pinned =
    open &&
    pin &&
    (!pin.agent || participants.includes(pin.agent)) &&
    (pin.kind !== 'live' || live[pin.agent]?.sessionId === pin.session);
  const manual = pinned
    ? pin
    : session && participants.includes(shared)
      ? { kind: 'live', agent: shared, session }
      : null;
  const next = useMemo(
    () =>
      open && visible
        ? screenCandidate(
            participants,
            feed.agents,
            live,
            feed.tasks.some((t) => t.state === 'queued' || t.state === 'running'),
            Date.now()
          )
        : null,
    [open, visible, participants, feed.agents, feed.tasks, live]
  );
  const key = screenKey(next);
  const autoKey = screenKey(automatic.view);
  const manualKey = screenKey(manual);
  useEffect(() => {
    if (pin && !pinned) setPin(null);
  }, [pin, pinned]);
  useEffect(() => {
    if (!visible) return;
    // The next automatic cut also observes the dwell of the manually displayed view.
    if (manualKey) {
      if (manualKey !== autoKey) setAutomatic({ view: manual, since: performance.now() });
      return;
    }
    if (autoKey === key) return;
    const switchView = () => {
      if (!document.hidden) setAutomatic({ view: next, since: performance.now() });
    };
    const wait = screenDelay(
      automatic.view?.kind === 'live' ? null : automatic.view,
      next,
      automatic.since,
      performance.now()
    );
    if (!wait) switchView();
    else {
      const timer = setTimeout(switchView, wait);
      return () => clearTimeout(timer);
    }
  }, [visible, manualKey, autoKey, key, automatic.since]);
  const fallback = automatic.view?.kind === 'live' ? next : automatic.view;
  let view = manual ?? (open && valid(fallback) ? (key === autoKey ? next : fallback) : null);
  if (view?.call) {
    const data = feed.agents[view.agent];
    if (data && data.sessionId === view.session) {
      const call =
        view.kind === 'tasks'
          ? data.calls?.findLast((entry) => entry.screen?.kind === 'tasks')
          : data.calls?.find((entry) => entry.call === view.call.call);
      if (call) view = { ...view, call };
    }
  }
  if (view?.kind === 'tasks' && !view.agent) {
    let plan;
    for (const agent of participants) {
      const data = feed.agents[agent];
      if (!data || !valid({ agent, session: data.sessionId })) continue;
      const call = data.calls?.findLast((entry) => entry.screen?.kind === 'tasks');
      if (call && (!plan || call.at > plan.at)) plan = call;
    }
    view = { ...view, call: plan };
  }
  return { view, pinned: !!pinned, setPin };
}

function Editor({ preview }) {
  const { file, patch, text } = preview;
  const files = parseUnifiedDiff(patch, file);
  if (!files.length && (text || patch)) {
    files.push({
      path: file,
      rows: (text || patch)
        .split('\n')
        .slice(0, 160)
        .map((line, i) => ({ after: text ? i + 1 : undefined, text: line })),
    });
  }
  return files.length
    ? files.map(
        ({ path, rows }, i) =>
          html`<section key=${i}>
            ${path && html`<h3>${path}</h3>`}
            <pre>
${rows.map(
                (row, index) =>
                  html`<span class="screen-line" data-change=${row.kind} key=${index}
                    ><span class="meta">${row.before}</span><span class="meta">${row.after}</span
                    ><code>${row.text}</code></span
                  >`
              )}</pre
            >
          </section>`
      )
    : html`<p class="meta">${file || 'Edit'} · No preview available.</p>`;
}

function TestRun({ call }) {
  const result = parseTestOutput(call.output);
  if (!result) return html`<${TerminalPreview} call=${call} />`;
  const { passed, failed, skipped, unit, names } = result;
  const total = passed + failed + skipped;
  return html`<p><strong>${unit} · ${total}</strong></p>
    <div class="screen-test-bar" aria-hidden="true">
      ${passed > 0 && html`<span class="test-passed" style=${{ flexGrow: passed }}></span>`}
      ${failed > 0 && html`<span class="test-failed" style=${{ flexGrow: failed }}></span>`}
      ${skipped > 0 && html`<span class="test-skipped" style=${{ flexGrow: skipped }}></span>`}
    </div>
    <p>${passed} passed · ${failed} failed · ${skipped} skipped</p>
    ${names.length > 0 &&
    html`<h3>Failures</h3>
      <ul>
        ${names.map((name) => html`<li key=${name}>${name}</li>`)}
      </ul>`} `;
}

function TerminalPreview({ call }) {
  return html`<pre><code><strong>$ ${call.detail}</strong>${call.output && '\n\n' + call.output}</code></pre>
    ${!call.output &&
    html`<p class="meta">${call.end === undefined ? 'Waiting for output…' : 'No output recorded.'}</p>`} `;
}

const taskStatus = {
  pending: 'Pending',
  in_progress: 'In progress',
  completed: 'Done',
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function Tasks({ items, tasks, name }) {
  return html`${items?.length > 0 &&
  html`<h3>Plan</h3>
    <ol>
      ${items.map(
        (item, i) =>
          html`<li key=${i}>
            <strong>${item.title}</strong
            ><span class="meta">
              · ${Object.hasOwn(taskStatus, item.status) ? taskStatus[item.status] : 'Pending'}</span
            >
          </li>`
      )}
    </ol>`}
  ${tasks.length > 0 &&
  html`<h3>Delegated tasks</h3>
    <ul>
      ${tasks.map(
        (task) =>
          html`<li key=${task.id}>
            <strong>${task.title ?? 'Task'}</strong
            ><span class="meta"> · ${name(task.from)} → ${name(task.to)} · ${taskStatus[task.state]}</span>
          </li>`
      )}
    </ul>`}
  ${!items?.length && !tasks.length && html`<p class="meta">No tasks in this meeting yet.</p>`} `;
}

export function SharedScreen({ view, presenter, name, tasks, pinned, setPin, motion, stopShare, ended }) {
  const frame = useRef(null);
  const scroll = useRef(null);
  const pinButton = useRef(null);
  const { kind, call, agent, session } = view;
  const title = agent ? name(agent) : '';
  const key = screenKey(view);
  const slide = motion ? 'screen-slide' : '';
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [key]);
  return html`<section class="stage" aria-label="Shared screen">
    <div class="stage-head">
      ${presenter && html`<img class="stage-camera" src=${agentAvatar(presenter)} width="40" height="28" alt="" />`}
      <div class="screen-caption" role="status">
        <strong>${title || labels[kind]}</strong>
        ${title && html`<span class="meta">${labels[kind]}</span>`}
      </div>
      <span class="spacer"></span>
      ${!ended &&
      kind !== 'tasks' &&
      html`<button
        class="btn small"
        onClick=${() => {
          pinButton.current?.focus();
          setPin({ kind: 'tasks' });
        }}
      >
        Tasks
      </button>`}
      ${!ended &&
      html`<button class="btn small" ref=${pinButton} onClick=${() => setPin(pinned ? null : view)}>
        ${pinned ? 'Unpin' : 'Pin'}
      </button>`}
    </div>
    <div class="screen-body">
      ${kind === 'live'
        ? html`<iframe
            ref=${frame}
            key=${key}
            class=${'term-frame ' + slide}
            title=${`Terminal of ${title}`}
            src=${`session/${encodeURIComponent(session)}`}
          ></iframe>`
        : html`<div class="screen-scroll" tabindex="0" role="region" aria-label=${labels[kind]} ref=${scroll}>
            <div class=${slide} key=${key}>
              ${kind === 'terminal'
                ? html`<${TerminalPreview} call=${call} />`
                : kind === 'editor'
                  ? html`<${Editor} preview=${call.screen} />`
                  : kind === 'tests'
                    ? html`<${TestRun} call=${call} />`
                    : html`<${Tasks} items=${call?.screen.items} tasks=${tasks} name=${name} />`}
            </div>
          </div>`}
    </div>
    ${kind === 'live' &&
    html`<div class="stage-actions">
      <button class="btn small primary" onClick=${() => frame.current?.focus()}>Take control</button>
      <button class="btn small" onClick=${stopShare}>Stop sharing</button>
    </div>`}
  </section>`;
}
