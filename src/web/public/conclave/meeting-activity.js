import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api } from './api.js';
import { eventClientId, onEventConnection, subscribe } from './events.js';

const leaseRequests = new Map();

function leaseRequest(path, open, skip = () => false) {
  const prior = leaseRequests.get(path) ?? Promise.resolve();
  const request = prior
    .catch(() => {})
    .then(() => (skip() ? null : api(path, { method: 'POST', body: { clientId: eventClientId, open } })));
  leaseRequests.set(path, request);
  void request
    .catch(() => {})
    .finally(() => {
      if (leaseRequests.get(path) === request) leaseRequests.delete(path);
    });
  return request;
}

export function useMeetingActivity(mid, open) {
  const [feed, setFeed] = useState({ agents: {}, tasks: [] });
  useEffect(() => {
    if (!open) return;
    const path = `api/meetings/${encodeURIComponent(mid)}/activity`;
    let stop = false;
    let connected = false;
    let request = false;
    let version = 0;
    const renew = async () => {
      if (stop || request || !connected) return;
      request = true;
      const start = version;
      try {
        const r = await leaseRequest(path, true, () => stop || !connected);
        if (!stop && r?.ok && r.json?.data && start === version) setFeed(r.json.data);
      } catch {
        // The next connection or renewal recovers the snapshot.
      } finally {
        request = false;
      }
    };
    const off = subscribe('agent:meetingActivity', (payload) => {
      if (payload.mid !== mid) return;
      version++;
      setFeed((previous) => ({ agents: { ...previous.agents, ...payload.agents }, tasks: payload.tasks }));
    });
    const disconnect = onEventConnection((online) => {
      connected = online;
      if (online) void renew();
      else {
        version++;
        setFeed((previous) => ({
          ...previous,
          agents: Object.fromEntries(
            Object.entries(previous.agents).map(([id, data]) => [
              id,
              data && { ...data, active: undefined, long: false },
            ])
          ),
        }));
      }
    });
    const timer = setInterval(renew, 15_000);
    return () => {
      stop = true;
      clearInterval(timer);
      disconnect();
      off();
      void leaseRequest(path, false).catch(() => {});
    };
  }, [mid, open]);
  return feed;
}

function duration(ms) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function ActivityTicker({ activity, visible, waiting, delegated, stalled }) {
  const [now, setNow] = useState(Date.now);
  const active = activity?.active;
  const since = active?.at;
  useEffect(() => {
    if (since === undefined || !visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since, visible]);
  if (!activity && !waiting && !delegated && !stalled) return null;
  const last = active ?? activity?.calls?.at(-1);
  const time = active
    ? duration(now - active.at)
    : last?.end === undefined || !last.running
      ? ''
      : duration(last.end - last.at);
  const label = last && [last.step ?? last.name, last.detail].filter(Boolean).join(' · ');
  const badges = [
    activity?.long && 'Over 1 min',
    activity?.quiet && 'Quiet 3 min',
    activity?.failed && 'Failed',
    activity?.repeated && 'Repeated',
    activity?.loop && 'Loop',
    waiting && `Waiting on ${waiting}`,
    delegated && `Task with ${delegated}`,
    stalled && 'Stalled',
  ].filter(Boolean);
  const usage = [
    activity?.model,
    activity?.tokens != null && `${activity.tokens.toLocaleString()} tokens`,
    activity?.planRemaining != null && `Plan ${Math.round(activity.planRemaining)}% left`,
  ].filter(Boolean);
  if (!label && !badges.length && !usage.length && activity?.context == null && activity?.test === undefined)
    return null;
  return html`<span class="tile-activity">
    ${label &&
    html`<span class="activity-line"
      ><span>${label}</span>${time && html`<span class="activity-duration">${time}</span>`}</span
    >`}
    ${(usage.length > 0 || activity?.context != null || activity?.test !== undefined) &&
    html`<span class="activity-metrics">
      ${usage.length > 0 && html`<span class="activity-usage">${usage.join(' · ')}</span>`}
      ${activity?.context != null &&
      html`<span class="activity-context">
        Ctx ${Math.round(activity.context)}%
        <meter aria-label="Context used" min="0" max="100" value=${activity.context}></meter>
      </span>`}
      ${activity?.test !== undefined &&
      html`<span class=${activity.test ? 'activity-pass' : 'activity-fail'}>
        <i aria-hidden="true"></i>${activity.test ? 'Tests passed' : 'Tests failed'}
      </span>`}
    </span>`}
    ${badges.length > 0 && html`<span class="activity-badges">${badges.join(' · ')}</span>`}
  </span>`;
}

export function ActivityDetails({ activity, name, visible, waiting, delegated, stalled }) {
  const counts = Object.entries(activity?.counts ?? {});
  return html`<section class="meet-summary meeting-activity-details" aria-label=${'Activity for ' + name}>
    <h3>${name}</h3>
    <${ActivityTicker}
      activity=${activity}
      visible=${visible}
      waiting=${waiting}
      delegated=${delegated}
      stalled=${stalled}
    />
    ${activity?.prompt &&
    html`<h4>Last prompt</h4>
      <p class="pre">${activity.prompt}</p>`}
    ${activity?.thought &&
    html`<h4>Latest thought</h4>
      <p class="pre">${activity.thought}</p>`}
    ${counts.length > 0 &&
    html`<h4>Tool counts</h4>
      <p>${counts.map(([tool, count]) => `${tool} ×${count}`).join(' · ')}</p>`}
    ${activity?.calls?.length > 0 &&
    html`<h4>Recent calls</h4>
      <ol class="activity-calls">
        ${[...activity.calls].reverse().map(
          (c) =>
            html`<li key=${c.call}>
              <strong>${c.name}</strong>
              ${c.end !== undefined &&
              html`<span class="meta">
                ${c.running ? duration(c.end - c.at) : ''}${c.ok === false ? ' · Failed' : ''}</span
              >`}
              ${c.detail && html`<div class="pre">${c.detail}</div>`}
            </li>`
        )}
      </ol>`}
    ${!activity && !waiting && !delegated && !stalled && html`<p class="meta">No recorded activity.</p>`}
  </section>`;
}

export function DelegationTree({ tasks, name }) {
  const children = new Map();
  const targets = new Set();
  for (const task of tasks) {
    if (!children.has(task.from)) children.set(task.from, new Map());
    const links = children.get(task.from);
    if (!links.has(task.to)) links.set(task.to, task.state);
    targets.add(task.to);
  }
  const expanded = new Set();
  const nodes = (links) =>
    html`<ul>
      ${[...links].map(([id, state]) => {
        const branch = !expanded.has(id) && children.get(id);
        expanded.add(id);
        return html`<li key=${id}>
          ${name(id)} ${state && html`<span class="meta">· ${state}</span>`} ${branch && nodes(branch)}
        </li>`;
      })}
    </ul>`;
  const roots = [...children.keys()].sort((a, b) => Number(targets.has(a)) - Number(targets.has(b)));
  return html`<section class="meet-summary activity-tree" aria-label="Delegation tree">
    <h3>Delegation tree</h3>
    ${roots.length
      ? roots.map((root) => !expanded.has(root) && nodes([[root, null]]))
      : html`<p class="meta">No delegations in this room.</p>`}
  </section>`;
}
