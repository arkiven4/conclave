# Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| P0 | refs cloned, fork at repo root, build green, docs | ✅ (boot smoke ✅) |
| P1 | Android app: login, session list, live terminal | ✅ verified on MatePad T10s |
| P2 | Agents + Hermes memory/skills, review, curator, /learn, scan+redact, verification guard, goals, e-stop, import/backup, context budget, review on local model | design approved, building next |
| P3 | Org chart + delegation across hosts, kanban, org memory, worktree workers, premium-manager/local-workers, structured results, quota routing, e-stop for delegation | |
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

Later: remaining meeting modes, voice, vector memory (optional local embeddings), remote GPU/VRAM stats.
