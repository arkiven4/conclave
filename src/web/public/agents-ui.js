/**
 * @fileoverview Conclave Agents panel (BRAINSTORM.md P2 step 9) mixed into ConclaveApp.prototype:
 * agent list + create, start a session or a goal as an agent, memory (own + shared USER.md),
 * skills (approve / archive / pin / revert), /learn, seed, curator, insights, the "What agents
 * learned" feed and the emergency stop. Everything an agent or a user wrote is rendered through
 * escapeHtml or textContent; row buttons are bound by delegation from data attributes, never
 * inline handlers built from that text.
 *
 * @mixin Extends ConclaveApp.prototype via Object.assign
 * @dependency app.js, api-client.js, constants.js (escapeHtml)
 * @loadorder after cron-ui.js
 */

Object.assign(ConclaveApp.prototype, {
  _isAgentsOpen() {
    return !!document.getElementById('agentsModal')?.classList.contains('active');
  },

  openAgents() {
    const el = document.getElementById('agentsModal');
    if (!el) return;
    el.classList.add('active');
    if (!this._agentsBound) {
      this._agentsBound = true;
      el.addEventListener('click', (e) => this._onAgentsClick(e));
      el.addEventListener('change', (e) => e.target.dataset?.act === 'org-boss' && this._onAgentsClick(e));
    }
    this.refreshAgents();
  },

  closeAgents() {
    document.getElementById('agentsModal')?.classList.remove('active');
  },

  _onAgentSkillLearned() {
    if (this._isAgentsOpen()) this.refreshAgents();
  },

  /** A task changed; a quota reroute is also told outside the panel. */
  _onAgentTask(data) {
    this._onAgentSkillLearned();
    const t = data?.task;
    if (data?.change === 'rerouted' && t) this.showToast(`Task "${t.title}" ${t.reason || 'rerouted'}`, 'warning');
  },

  /** fetch → { ok, data, error } with the server's own error text. */
  async _agentCall(path, method = 'GET', body) {
    const res = await this._api(path, { method, body });
    if (!res) return { ok: false, error: 'Server unreachable' };
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* empty body */
    }
    if (!res.ok || json?.success === false) return { ok: false, error: json?.error || `HTTP ${res.status}` };
    return { ok: true, data: json && 'data' in json ? json.data : json };
  },

  _agentsNote(text, isError = false) {
    const el = document.getElementById('agentsNote');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = isError ? 'var(--red)' : '';
  },

  async refreshAgents() {
    const [agents, estop, learned, cliMcp, org, tasks, usage, members, hub] = await Promise.all([
      this._agentCall('/api/agents'),
      this._agentCall('/api/agents/estop'),
      this._agentCall('/api/agents/learned?limit=15'),
      this._agentCall('/api/agents/cli-mcp'),
      this._agentCall('/api/org'),
      this._agentCall('/api/tasks'),
      this._agentCall('/api/agents/usage'),
      this._agentCall('/api/hub/members'),
      this._agentCall('/api/member'),
    ]);
    const mcpBox = document.getElementById('agentsCliMcp');
    if (mcpBox) {
      mcpBox.innerHTML = (cliMcp.ok && Array.isArray(cliMcp.data) ? cliMcp.data : [])
        .map(
          (
            c
          ) => `<label class="cron-job-meta" title="Adds one conclave entry to this CLI's own MCP config (backed up first), so its sessions can save memory and skills">
            <input type="checkbox" data-act="cli-mcp" data-cli="${escapeHtml(c.cli)}"${c.registered ? ' checked' : ''}>
            Memory tools for ${escapeHtml(c.name)}</label>`
        )
        .join(' ');
    }
    this._agents = agents.ok && Array.isArray(agents.data) ? agents.data : [];
    if (!this._agents.some((a) => a.id === this._agentSel)) this._agentSel = this._agents[0]?.id;
    this._renderAgentsTop(estop.ok ? estop.data : null, learned.ok ? learned.data : []);
    this._org = org.ok ? org.data : null;
    this._renderAgentsOrg();
    this._renderAgentsTasks(tasks.ok && Array.isArray(tasks.data) ? tasks.data : []);
    this._renderAgentsUsage(usage.ok && Array.isArray(usage.data) ? usage.data : []);
    this._members = members.ok && Array.isArray(members.data) ? members.data : [];
    this._renderAgentsHub(this._members, hub.ok ? hub.data : null);
    await this._renderAgentDetail();
  },

  /** Tree of reporting lines; each agent's boss is a select. Peers, limits: the JSON editor below it. */
  _renderAgentsOrg() {
    const box = document.getElementById('agentsOrg');
    if (!box) return;
    const org = this._org?.nodes ? this._org : { nodes: {}, peers: [] };
    const boss = (id) => org.nodes[id]?.reportsTo || 'human';
    const rows = [];
    const walk = (parent, depth) => {
      for (const a of this._agents.filter((x) => boss(x.id) === parent)) {
        if (rows.some((r) => r.a.id === a.id)) continue;
        rows.push({ a, depth });
        walk(a.id, depth + 1);
      }
    };
    walk('human', 0);
    for (const a of this._agents) if (!rows.some((r) => r.a.id === a.id)) rows.push({ a, depth: 0 });
    const opts = (self) =>
      ['human', ...this._agents.map((x) => x.id).filter((x) => x !== self)]
        .map(
          (o) =>
            `<option value="${escapeHtml(o)}"${o === boss(self) ? ' selected' : ''}>${escapeHtml(o === 'human' ? 'you' : o)}</option>`
        )
        .join('');
    box.innerHTML =
      rows
        .map(
          ({ a, depth }) => `<div class="cron-job-meta" style="padding-left:${depth * 1.2}em">
            <b>${escapeHtml(a.name)}</b> ${escapeHtml(a.role || '')} · reports to
            <select data-act="org-boss" data-id="${escapeHtml(a.id)}">${opts(a.id)}</select></div>`
        )
        .join('') +
      `<details><summary class="cron-job-meta">Peers, responsibilities, limits (JSON)</summary>
        <textarea id="agentsOrgJson" rows="8" style="width:100%;font-family:monospace">${escapeHtml(JSON.stringify(org, null, 2))}</textarea>
        <button class="btn-toolbar btn-sm" data-act="org-save">Save organization</button></details>`;
  },

  _renderAgentsTasks(tasks) {
    const box = document.getElementById('agentsTasks');
    if (!box) return;
    const cols = ['queued', 'running', 'done', 'failed', 'cancelled'];
    const card = (t) => `<div class="agents-card">
        <div class="cron-job-name">${escapeHtml(t.title)}</div>
        <div class="cron-job-meta">${escapeHtml(t.from)} → ${escapeHtml(t.to)}${t.cli ? ` · ${escapeHtml(t.cli)}` : ''}${t.reason ? ` · ${escapeHtml(t.reason)}` : ''}</div>
        ${t.result ? `<div class="cron-job-meta">${escapeHtml(t.result.status)}: ${escapeHtml(t.result.summary)}</div>` : ''}
        ${['queued', 'running'].includes(t.state) ? `<button class="btn-toolbar btn-sm" data-act="task-cancel" data-task="${escapeHtml(t.id)}">Cancel</button>` : ''}
        ${['failed', 'cancelled'].includes(t.state) ? `<button class="btn-toolbar btn-sm" data-act="task-retry" data-task="${escapeHtml(t.id)}">Retry</button>` : ''}
      </div>`;
    box.innerHTML = cols
      .map((c) => {
        const list = tasks.filter((t) => t.state === c).slice(0, 30);
        return `<div class="agents-col"><div class="cron-job-meta"><b>${c}</b> (${list.length})</div>${list.map(card).join('')}</div>`;
      })
      .join('');
  },

  _renderAgentsHub(members, hub) {
    const mbox = document.getElementById('agentsMembers');
    if (mbox) {
      mbox.innerHTML = members.length
        ? members
            .map(
              (m) => `<div class="cron-job-meta"><b>${escapeHtml(m.name)}</b> (${escapeHtml(m.id)}) ·
                ${m.online ? '<span class="cron-badge">online</span>' : '<span class="cron-badge cron-badge-off">offline</span>'}
                ${m.clis?.length ? ` · CLIs ${escapeHtml(m.clis.join(', '))}` : ''}${m.cases?.length ? ` · cases ${escapeHtml(m.cases.join(', '))}` : ''}
                ${m.estop ? ' · <span class="cron-badge cron-badge-off">e-stop</span>' : ''}
                <button class="btn-toolbar btn-sm" data-act="member-revoke" data-member="${escapeHtml(m.id)}">Revoke</button></div>`
            )
            .join('')
        : '<div class="form-hint">No other computers. Add one, then paste its token into that computer\'s Agents panel.</div>';
    }
    const hbox = document.getElementById('agentsHub');
    if (hbox) {
      const st = hub?.status?.state || 'off';
      hbox.innerHTML = hub?.configured
        ? `<div class="cron-job-meta">Hub ${escapeHtml(hub.hubUrl)} · <b>${escapeHtml(st)}</b>${hub.status?.lastError ? ` · ${escapeHtml(hub.status.lastError)}` : ''}
             · allows CLIs ${escapeHtml((hub.clis || []).join(', ') || 'none')} · cases ${escapeHtml((hub.cases || []).join(', ') || 'none')}
             <button class="btn-toolbar btn-sm" data-act="hub-set">Edit…</button>
             <button class="btn-toolbar btn-sm" data-act="hub-leave">Leave hub</button></div>`
        : `<div class="form-hint">This computer keeps its own agents. <button class="btn-toolbar btn-sm" data-act="hub-set">Join a hub…</button></div>`;
    }
  },

  _renderAgentsUsage(readings) {
    const box = document.getElementById('agentsUsage');
    if (!box) return;
    box.innerHTML = readings.length
      ? readings
          .map(
            (u) => `<div class="cron-job-meta"><b>${escapeHtml(u.label)}</b> · ${escapeHtml(u.tier)} ·
              ${u.remainingPct == null ? 'unknown' : `${escapeHtml(String(Math.round(u.remainingPct)))}% left`}
              ${u.resetsAt ? ` · resets ${escapeHtml(new Date(u.resetsAt).toLocaleString())}` : ''}
              ${u.benchedUntil ? ` · <span class="cron-badge cron-badge-off">benched</span>` : ''}
              ${u.note ? ` · ${escapeHtml(u.note)}` : ''}</div>`
          )
          .join('')
      : '<div class="form-hint">No readings yet.</div>';
  },

  _renderAgentsTop(estop, learned) {
    const bar = document.getElementById('agentsEstop');
    if (bar) {
      const on = !!estop?.active;
      bar.innerHTML = on
        ? `<span class="cron-badge cron-badge-off">EMERGENCY STOP ON</span> ${escapeHtml(estop.reason || '')}
           <button class="btn-toolbar btn-sm" data-act="estop-off">Resume agents</button>`
        : `<button class="btn-toolbar btn-sm" data-act="estop-on" title="Pause every agent loop and review; refuse new agent sessions">Emergency stop</button>`;
    }
    const list = document.getElementById('agentsList');
    if (list) {
      list.innerHTML = this._agents.length
        ? this._agents
            .map(
              (
                a
              ) => `<div class="cron-job-row${a.id === this._agentSel ? ' agents-sel' : ''}" data-act="select" data-id="${escapeHtml(a.id)}">
                <div class="cron-job-main"><div class="cron-job-name">${escapeHtml(a.name)}
                  <span class="cron-badge">${escapeHtml(a.preferredCli || '')}</span></div>
                  <div class="cron-job-meta">${escapeHtml(a.role || a.id)}</div></div></div>`
            )
            .join('')
        : '<div class="form-hint">No agents yet.</div>';
    }
    const feed = document.getElementById('agentsLearned');
    if (feed) {
      feed.innerHTML = (learned || []).length
        ? learned
            .map(
              (e) =>
                `<div class="cron-job-meta">${escapeHtml(new Date(e.at).toLocaleString())} · <b>${escapeHtml(e.agentId)}</b> ${escapeHtml(e.name)} v${escapeHtml(String(e.version))} <span class="cron-badge">${escapeHtml(e.status)}</span> by ${escapeHtml(e.writer)}</div>`
            )
            .join('')
        : '<div class="form-hint">Nothing learned yet.</div>';
    }
  },

  async _renderAgentDetail() {
    const box = document.getElementById('agentsDetail');
    if (!box) return;
    const id = this._agentSel;
    if (!id) {
      box.innerHTML = '';
      return;
    }
    const q = encodeURIComponent(id);
    const [ins, mem, user, skills, orgMem] = await Promise.all([
      this._agentCall(`/api/agents/${q}/insights`),
      this._agentCall(`/api/agents/${q}/memory?target=memory`),
      this._agentCall(`/api/agents/${q}/memory?target=user`),
      this._agentCall(`/api/agents/${q}/skills`),
      this._agentCall(`/api/agents/${q}/memory?target=org`),
    ]);
    const i = ins.data || {};
    const entries = (view, target) =>
      (view.data?.entries || [])
        .map(
          (
            m
          ) => `<div class="cron-job-row"><div class="cron-job-main"><div class="cron-job-meta agents-text">${escapeHtml(m.text)}</div>
            <div class="cron-job-meta">${escapeHtml(m.provenance?.writer || '')}</div></div>
            <div class="cron-job-actions"><button class="btn-toolbar btn-sm" data-act="mem-del" data-target="${target}" data-text="${escapeHtml(m.text)}">Delete</button></div></div>`
        )
        .join('') || '<div class="form-hint">Empty.</div>';
    const skillRows =
      (skills.data || [])
        .map((s) => {
          const n = escapeHtml(s.name);
          const btn = (act, label) =>
            `<button class="btn-toolbar btn-sm" data-act="${act}" data-name="${n}">${label}</button>`;
          return `<div class="cron-job-row"><div class="cron-job-main">
              <div class="cron-job-name">${n} <span class="cron-badge">${escapeHtml(s.status)}</span>
                ${s.pinned ? '<span class="cron-badge">pinned</span>' : ''}${s.shared ? '<span class="cron-badge">shared</span>' : ''}
                <span class="cron-badge">v${escapeHtml(String(s.version))}</span></div>
              <div class="cron-job-meta">${escapeHtml(s.description || '')}</div></div>
            <div class="cron-job-actions">${s.status !== 'active' ? btn('skill-approve', 'Approve') : btn('skill-archive', 'Archive')}
              ${btn(s.pinned ? 'skill-unpin' : 'skill-pin', s.pinned ? 'Unpin' : 'Pin')}
              ${s.version > 1 ? btn('skill-revert', 'Revert') : ''}</div></div>`;
        })
        .join('') || '<div class="form-hint">No skills yet.</div>';
    box.innerHTML = `
      <div class="cron-toolbar">
        <button class="btn-toolbar btn-primary btn-sm" data-act="start">Start session</button>
        <button class="btn-toolbar btn-sm" data-act="goal">Start with goal…</button>
        <button class="btn-toolbar btn-sm" data-act="learn">Learn from text…</button>
        <button class="btn-toolbar btn-sm" data-act="seed">Seed from case…</button>
        <button class="btn-toolbar btn-sm" data-act="curate">Run curator</button>
        <button class="btn-toolbar btn-sm" data-act="host" title="Run this agent's delegated tasks on another computer of the hub">Run on…</button>
        <button class="btn-toolbar btn-sm" data-act="chain" title="CLIs to try in order when one runs out of quota (subscription, then free, then local)">CLI chain…</button>
        <button class="btn-toolbar btn-sm" data-act="delete">Delete agent</button>
      </div>
      <div class="cron-job-meta">Sessions ${escapeHtml(String(i.sessions?.total ?? 0))} (${escapeHtml(String(i.sessions?.live ?? 0))} live)
        · tokens in ${escapeHtml(String(i.inputTokens ?? 0))} / out ${escapeHtml(String(i.outputTokens ?? 0))}
        · cost $${escapeHtml(String(i.totalCost ?? 0))} · reviews ${escapeHtml(String(i.reviews?.total ?? 0))}
        · tasks given ${escapeHtml(String(i.tasks?.given ?? 0))}, done ${escapeHtml(String(i.tasks?.done ?? 0))}, failed ${escapeHtml(String(i.tasks?.failed ?? 0))}</div>
      <div class="form-section-header">Memory</div>${entries(mem, 'memory')}
      <div class="form-section-header">About you (USER.md, shared by all agents)</div>${entries(user, 'user')}
      <div class="form-section-header">Organization memory (shared; managers and you write it)
        <button class="btn-toolbar btn-sm" data-act="org-mem-add">Add…</button></div>${entries(orgMem, 'org')}
      <div class="form-section-header">Skills</div>${skillRows}`;
  },

  async _onAgentsClick(e) {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    const id = this._agentSel;
    const base = id ? `/api/agents/${encodeURIComponent(id)}` : '';
    const name = t.dataset.name ? encodeURIComponent(t.dataset.name) : '';
    let r;
    switch (act) {
      case 'select':
        this._agentSel = t.dataset.id;
        return this.refreshAgents();
      case 'org-boss': {
        if (e.type !== 'change') return;
        const org = this._org?.nodes ? this._org : { nodes: {}, peers: [] };
        org.nodes[t.dataset.id] = { ...(org.nodes[t.dataset.id] || {}), reportsTo: t.value };
        r = await this._agentCall('/api/org', 'PUT', org);
        break;
      }
      case 'org-save': {
        let body;
        try {
          body = JSON.parse(document.getElementById('agentsOrgJson')?.value || '{}');
        } catch {
          return this._agentsNote('Organization JSON does not parse', true);
        }
        r = await this._agentCall('/api/org', 'PUT', body);
        break;
      }
      case 'chain': {
        const cur = this._agents.find((a) => a.id === id);
        const txt = prompt(
          'CLI chain as JSON, tried in order, e.g. [{"cli":"claude"},{"cli":"copilot"},{"cli":"opencode","endpoint":"openrouter","model":"openrouter/free"}]',
          JSON.stringify(cur?.cliChain || [])
        );
        if (txt === null) return;
        let chain;
        try {
          chain = JSON.parse(txt || '[]');
        } catch {
          return this._agentsNote('CLI chain JSON does not parse', true);
        }
        r = await this._agentCall(base, 'PATCH', { cliChain: chain });
        break;
      }
      case 'host': {
        const opts = ['local', ...(this._members || []).map((m) => `${m.id} (${m.name})`)];
        const pick = prompt(
          `Run delegated tasks on: ${opts.join(', ')}`,
          this._agents.find((a) => a.id === id)?.host || 'local'
        );
        if (!pick) return;
        r = await this._agentCall(base, 'PATCH', { host: pick.trim().split(/\s/)[0] });
        break;
      }
      case 'member-new': {
        const nm = prompt('Name of the other computer');
        if (!nm) return;
        r = await this._agentCall('/api/hub/members', 'POST', { name: nm });
        if (r.ok)
          prompt('Token for that computer (shown once; paste it in its Agents panel → Join a hub):', r.data.token);
        break;
      }
      case 'member-revoke':
        if (!confirm('Revoke this computer? Its token stops working at once.')) return;
        r = await this._agentCall(`/api/hub/members/${encodeURIComponent(t.dataset.member)}`, 'DELETE');
        break;
      case 'hub-set': {
        const hubUrl = prompt('Hub URL (e.g. https://hub.tailnet.ts.net:3000)');
        if (!hubUrl) return;
        const token = prompt('Member token from the hub (leave empty to keep the saved one)') || undefined;
        const clis = (prompt('CLIs the hub may start here, comma separated', 'claude') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const cases = (prompt('Case names the hub may use here, comma separated') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        r = await this._agentCall('/api/member', 'PUT', { hubUrl, token, clis, cases });
        break;
      }
      case 'hub-leave':
        if (!confirm('Stop being a member of this hub?')) return;
        r = await this._agentCall('/api/member', 'PUT', { hubUrl: '' });
        break;
      case 'task-new': {
        const to = prompt(`Hand a task to which agent? (${this._agents.map((a) => a.id).join(', ')})`);
        if (!to) return;
        const title = prompt('Title');
        const brief = title && prompt('Brief (what to do, self-contained)');
        if (!brief) return;
        r = await this._agentCall('/api/tasks', 'POST', { to, title, brief });
        break;
      }
      case 'task-cancel':
      case 'task-retry':
        r = await this._agentCall(`/api/tasks/${encodeURIComponent(t.dataset.task)}/${act.slice(5)}`, 'POST', {});
        break;
      case 'usage-refresh':
        r = await this._agentCall('/api/agents/usage/refresh', 'POST', {});
        break;
      case 'new': {
        const nm = prompt('Agent name');
        if (!nm) return;
        r = await this._agentCall('/api/agents', 'POST', { name: nm, role: prompt('Role (optional)') || '' });
        if (r.ok) this._agentSel = r.data.id;
        break;
      }
      case 'cli-mcp':
        r = await this._agentCall('/api/agents/cli-mcp', 'POST', { cli: t.dataset.cli, on: t.checked });
        break;
      case 'estop-on':
        r = await this._agentCall('/api/agents/estop', 'POST', { on: true, reason: prompt('Reason (optional)') || '' });
        break;
      case 'estop-off':
        r = await this._agentCall('/api/agents/estop', 'POST', { on: false });
        break;
      case 'start':
        r = await this._agentCall(`${base}/sessions`, 'POST', {});
        break;
      case 'goal': {
        const goal = prompt('Goal (the agent loops on it until done)');
        if (!goal) return;
        const mins = parseInt(prompt('Deadline in minutes (empty = none)') || '', 10);
        r = await this._agentCall(`${base}/sessions`, 'POST', { goal, ...(mins > 0 ? { deadlineMinutes: mins } : {}) });
        break;
      }
      case 'learn': {
        const text = prompt('Paste notes to turn into a draft skill');
        if (!text) return;
        r = await this._agentCall(`${base}/learn`, 'POST', { text });
        if (r.ok) this._agentsNote('Learning in the background; the draft appears under Skills.');
        break;
      }
      case 'seed': {
        const caseName = prompt('Case name to read CLAUDE.md / AGENTS.md / Claude auto-memory from');
        if (!caseName) return;
        this._agentsNote('Seeding…');
        r = await this._agentCall(`${base}/seed`, 'POST', { caseName });
        if (r.ok) this._agentsNote(`Seeded ${r.data.applied} entries from ${r.data.sources.join(', ')}.`);
        break;
      }
      case 'curate':
        r = await this._agentCall(`${base}/curate`, 'POST', {});
        if (r.ok) this._agentsNote('Curator running in the background.');
        break;
      case 'delete':
        if (!confirm(`Delete agent "${id}" and its memory and skills?`)) return;
        r = await this._agentCall(base, 'DELETE');
        break;
      case 'org-mem-add': {
        const text = prompt('Organization memory entry (a decision or fact every agent should know)');
        if (!text) return;
        r = await this._agentCall(`${base}/memory`, 'POST', { target: 'org', op: 'add', text });
        break;
      }
      case 'mem-del':
        r = await this._agentCall(`${base}/memory`, 'POST', {
          target: t.dataset.target,
          op: 'remove',
          match: t.dataset.text.slice(0, 400),
        });
        break;
      case 'skill-approve':
      case 'skill-archive':
        r = await this._agentCall(`${base}/skills/${name}/state`, 'POST', {
          status: act === 'skill-approve' ? 'active' : 'archived',
        });
        break;
      case 'skill-pin':
      case 'skill-unpin':
        r = await this._agentCall(`${base}/skills/${name}/state`, 'POST', { pinned: act === 'skill-pin' });
        break;
      case 'skill-revert': {
        const hist = await this._agentCall(`${base}/skills/${name}/history`);
        const older = (hist.data || []).filter((h) => !h.current).map((h) => h.version);
        const v = parseInt(prompt(`Revert to which version? (${older.join(', ')})`, String(older[0] ?? '')) || '', 10);
        if (!v) return;
        r = await this._agentCall(`${base}/skills/${name}/revert`, 'POST', { version: v });
        break;
      }
      default:
        return;
    }
    if (r && !r.ok) this._agentsNote(r.error, true);
    else if (!['learn', 'seed', 'curate'].includes(act)) this._agentsNote('');
    this.refreshAgents();
  },
});
