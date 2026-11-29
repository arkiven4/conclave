# Implementation plan

Approved 2026-11-29. Phase details change only through docs/agentmeet/BRAINSTORM.md.

## Phases
**P0 Setup.** Clone the refs into `code_reference/`, fork at the repo root, and run `npm install --ignore-scripts` plus the manual build. Confirm Codeman runs locally. Read the real REST/WS/SSE API (`src/web/routes/*`, terminal WS in `src/web/server.ts`) and the remote SSH code (`src/remote-hosts.ts`). Write the docs and GAP_ANALYSIS from the source.

**P1 Android skeleton on the existing Codeman API.** Kotlin + Jetpack Compose, minSdk 26. Login with Codeman basic auth/cookie. Session list over SSE. Terminal uses the **Termux `terminal-view`/`terminal-emulator` libs (Apache-2.0)** fed by Codeman's terminal websocket, so we don't write a VT emulator. Reach the server over Tailscale/LAN with `CODEMAN_PASSWORD` set. This proves the native UI before any backend change.

**P2 Agent identity + memory + skills (server).**
- `agents/<id>/profile.yaml, SOUL.md, MEMORY.md, USER.md, skills/`, stored under `~/.codeman/agents/`. JSON/YAML files follow Codeman's file-storage pattern.
- Port the Hermes memory design: capped MEMORY.md/USER.md with `§` delimiter, a snapshot injected at session start, and `memory` add/patch/remove tools in `src/mcp-server.ts`.
- Session search: SQLite FTS5 via built-in `node:sqlite` (Node 22 has it, no new dependency). `shortcut: node:sqlite is experimental; swap to better-sqlite3 if it breaks`.
- Injection: reuse `src/templates/claude-md.ts` to write SOUL + memory snapshot into the session dir (CLAUDE.md for claude, AGENTS.md for codex/opencode/agy).
- Learning loop: a post-session review prompt ported from Hermes `background_review.py`. Skills it creates are disabled until the user approves them.

**P3 Org + delegation.** An `org.json` with reporting lines and a delegation allow-list. Extend `src/mcp-server.ts`: `list_agents`, `delegate_task(agent, host)`, `task_status`, `task_result`, `cancel_task`, with depth limit and timeout. Tasks are stored as JSON. Remote hosts reuse `src/remote-hosts.ts`.

**P4 Meeting room.** On Android: a Compose `LazyVerticalGrid` of tiles (avatar, name, role, provider, host, status) driven by SSE. Tap a tile to open the agent panel with the terminal. Server side: a meeting coordinator that does round-robin turn-taking with a turn/token cap and keeps a transcript. Start with standup + brainstorm modes and add the rest after.

**P5 Security & reliability.** Audit log, permission checks on the delegation MCP tools, reconnect handling on Android.

## Verification
- P0: `npm run build && npm test` at the repo root, and the Codeman web UI loads at localhost.
- P1: install the APK on the 2GB tablet, attach to a live `claude` session over Tailscale, type into it, and check RAM in `adb shell dumpsys meminfo` (target under 150MB).
- P2: create an agent, end its session, start a new one, and confirm the memory snapshot shows up in CLAUDE.md. Unit tests for the memory store.
- P3: a Claude agent on host A delegates to an agent on host B over SSH and the result comes back (AGENTMEET.md acceptance criteria 8–10).
- P4: 4 agents shown as tiles on the tablet, with status changes live.


## Changes after the P2 brainstorm (2026-11-29)

P2 scope is the full design in `docs/agentmeet/BRAINSTORM.md` § P2, including the Hermes additions: curator, /learn,
injection scan, secret redaction, skill versions, insights, learning graph API, memory provider interface,
review modes (fork / Stop-hook), verification guard, goals (agent + Ralph Loop), basic emergency stop.
P3 adds: organizational memory, task history, Hermes-style kanban, delegation budgets, emergency stop for delegation.
P4 adds: learning graph view, Mixture-of-Agents meeting mode.
