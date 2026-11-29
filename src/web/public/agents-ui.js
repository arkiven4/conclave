/**
 * @fileoverview AgentMeet Agents panel (BRAINSTORM.md P2 step 9) mixed into CodemanApp.prototype:
 * agent list + create, start a session or a goal as an agent, memory (own + shared USER.md),
 * skills (approve / archive / pin / revert), /learn, seed, curator, insights, the "What agents
 * learned" feed and the emergency stop. Everything an agent or a user wrote is rendered through
 * escapeHtml or textContent; row buttons are bound by delegation from data attributes, never
 * inline handlers built from that text.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency app.js, api-client.js, constants.js (escapeHtml)
 * @loadorder after cron-ui.js
 */

Object.assign(CodemanApp.prototype, {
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
    }
    this.refreshAgents();
  },

  closeAgents() {
    document.getElementById('agentsModal')?.classList.remove('active');
  },

  _onAgentSkillLearned() {
    if (this._isAgentsOpen()) this.refreshAgents();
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
    const [agents, estop, learned, cliMcp] = await Promise.all([
      this._agentCall('/api/agents'),
      this._agentCall('/api/agents/estop'),
      this._agentCall('/api/agents/learned?limit=15'),
      this._agentCall('/api/agents/cli-mcp'),
    ]);
    const mcpBox = document.getElementById('agentsCliMcp');
    if (mcpBox) {
      mcpBox.innerHTML = (cliMcp.ok && Array.isArray(cliMcp.data) ? cliMcp.data : [])
        .map(
          (
            c
          ) => `<label class="cron-job-meta" title="Adds one agentmeet entry to this CLI's own MCP config (backed up first), so its sessions can save memory and skills">
            <input type="checkbox" data-act="cli-mcp" data-cli="${escapeHtml(c.cli)}"${c.registered ? ' checked' : ''}>
            Memory tools for ${escapeHtml(c.name)}</label>`
        )
        .join(' ');
    }
    this._agents = agents.ok && Array.isArray(agents.data) ? agents.data : [];
    if (!this._agents.some((a) => a.id === this._agentSel)) this._agentSel = this._agents[0]?.id;
    this._renderAgentsTop(estop.ok ? estop.data : null, learned.ok ? learned.data : []);
    await this._renderAgentDetail();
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
    const [ins, mem, user, skills] = await Promise.all([
      this._agentCall(`/api/agents/${q}/insights`),
      this._agentCall(`/api/agents/${q}/memory?target=memory`),
      this._agentCall(`/api/agents/${q}/memory?target=user`),
      this._agentCall(`/api/agents/${q}/skills`),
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
        <button class="btn-toolbar btn-sm" data-act="delete">Delete agent</button>
      </div>
      <div class="cron-job-meta">Sessions ${escapeHtml(String(i.sessions?.total ?? 0))} (${escapeHtml(String(i.sessions?.live ?? 0))} live)
        · tokens in ${escapeHtml(String(i.inputTokens ?? 0))} / out ${escapeHtml(String(i.outputTokens ?? 0))}
        · cost $${escapeHtml(String(i.totalCost ?? 0))} · reviews ${escapeHtml(String(i.reviews?.total ?? 0))}</div>
      <div class="form-section-header">Memory</div>${entries(mem, 'memory')}
      <div class="form-section-header">About you (USER.md, shared by all agents)</div>${entries(user, 'user')}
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
