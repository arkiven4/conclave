# Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| P0 | refs cloned, fork at repo root, build green, docs | ✅ (boot smoke ✅) |
| P1 | Android app: login, session list, live terminal | ✅ verified on MatePad T10s |
| P2 | Agents + Hermes memory/skills, review, curator, /learn, scan+redact, verification guard, goals, e-stop, import/backup, context budget, review on local model | ✅ built + accepted (claude, agy, codex, opencode) |
| P3 | Org chart + delegation across hosts, kanban, org memory, worktree workers, premium-manager/local-workers, structured results, quota routing, e-stop for delegation | built, unit tested, live acceptance 1-5 passed 2026-11-30 (see BRAINSTORM) |
| P4 | Meeting room (tiles + coordinator), Mixture-of-Agents, learning graph view | |
| P5 | Audit, permissions, approval allowlist suggestions, reconnect hardening | |

## P2 build steps

- [x] 1. Agent store + profile CRUD + session→agent map + start-session-as-agent (`/api/agents`)
- [x] 2. Snapshot + injection scan + secret redaction + delivery (claude: `--append-system-prompt-file`; others: first prompt)
- [x] 3. MCP memory/skill tools with write gate (claude gets the server via `--mcp-config`)
- [x] 4. FTS5 search + episodic summaries (`agents.db`, claude transcripts + review summaries, 90-day retention)
- [x] 5. Review modes + verification guard (fork / one-shot / Stop-hook / typed; `verify:` line in PROJECT.md; daily budget, e-stop flag)
- [x] 6. Skills lifecycle, versions, shared library, import/export, /learn, curator (starter skills deferred; no URL learn sources)
- [x] 7. Goals + e-stop (goal = Ralph Loop + respawn, deadline watcher; e-stop pauses loops, kills review forks, refuses agent sessions)
- [x] 8. Insights, graph, provider interface, seed-from-CLAUDE.md, backup (cost from statusline, tokens from transcripts; restore adds, never overwrites)
- [x] 9. Web UI panels (Agents button + modal, agents-ui.js)

## P3 build steps (unit tested; live checks deferred to the end, human decision 2026-11-29)

- [x] 1. Org chart store + snapshot slice + Organization UI (`/api/org`, `agents/_org.json`)
- [x] 2. Task store + pure state machine + dedupe/depth guards + API (`/api/tasks`, `agents/_tasks/`)
- [x] 3. MCP delegation tools (list_agents, delegate_task, task_status, task_result, cancel_task, report_result)
- [x] 4. Watcher (deadline, budget, lost worker, e-stop) + worker cap queue
- [x] 5. Task board in the Agents panel
- [x] 6. Worktree workers (`worktree: true` → managed worktree `<case>/.claude/worktrees/<taskId>`)
- [x] 7. Usage monitor (10 min; plan-usage feed, OpenRouter key, endpoint health, `/usage` probe for agy/cursor) + auto-router (`cliChain`, floor + bench in `agents/_quota.json`, limit-hit reroute) + cursor-agent as a `clis.json` custom entry (`config/agentmeet/clis.cursor-agent.json`, turn-end via `.cursor/hooks.json`)
- [x] 8. Hub + members (member token `amm_`, only `/api/hub/m/*`; job long-poll; hub-built snapshot; member forwards `/api/agents/self/*` + `/api/tasks*` to the hub; local allowlist of CLIs + case names; pane-output transcript upload; agent `host`; Computers + member UI)
- [x] 9. Org memory (`agents/_org/MEMORY.md`, managers + user write) + task history (`_tasks/index.jsonl`, FTS session search, insights `tasks`)

Later: remaining meeting modes, voice, vector memory (optional local embeddings), remote GPU/VRAM stats.
