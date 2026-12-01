# Architecture

```text
 Android tablet (Kotlin)          Desktop browser
   │  HTTPS/WSS over Tailscale       │  Conclave web UI (unchanged)
   └──────────────┬──────────────────┘
                  ▼
   repo root = Conclave fork (Node 22, TypeScript, Fastify 5)
     REST  /api/*            sessions, cases, hosts, ...  (+ new: agents, org, tasks, meetings, memory)
     SSE   /api/events       live state events
     WS    /ws/sessions/:id/terminal   terminal I/O
     MCP   `conclave mcp`     stdio JSON-RPC for agents (+ new delegation/memory tools)
     store ~/.conclave/       JSON files (state.json, ...) + new agents/ dir
                  │ tmux -L conclave (local)   │ ssh → tmux -L conclave-remote (remote)
                  ▼                           ▼
            CLI agents: claude, codex, agy, opencode, ...
```

## Facts verified from Conclave source (conclave@1.52.0)

| Area | Where | Notes |
|---|---|---|
| Sessions | `src/session.ts`, `src/tmux-manager.ts` | tmux only for non-claude CLIs; node-pty attaches |
| CLI providers | `src/config/cli-registry/` | `CliEntry` per mode; no id-branching outside `stock.ts` (enforced by tests) |
| Session list | `GET /api/sessions` (`src/web/routes/session-routes.ts:1167`) | |
| Terminal WS | `GET /ws/sessions/:id/terminal?cid=` (`src/web/routes/ws-routes.ts`) | JSON frames, see below |
| Events | `GET /api/events` (`src/web/server.ts:1224`) | SSE; keepalive is named event `sse:heartbeat` |
| Auth | `src/web/middleware/auth.ts` | HTTP Basic (`CONCLAVE_USERNAME`/`CONCLAVE_PASSWORD`) then cookie `conclave_session` (24h, in memory) |
| Device tokens (ours) | `src/device-tokens.ts`, `routes/device-token-routes.ts` | `Authorization: Bearer cmdt_…`, 30 d fixed, survives restart; see BRAINSTORM P1 |
| Host/Origin policy | `src/web/network-auth-policy.ts` | IP-literal Host always allowed; missing Origin allowed (native clients OK) |
| Remote hosts | `src/remote-hosts.ts` | `ssh -o BatchMode=yes`; all ssh args via `buildSshConnectionArgs()` |
| MCP | `src/mcp-server.ts` | 7 tools; client of the HTTP API; remote host only via a remote-configured case |
| Orchestrator | `src/orchestrator*.ts` | phased plan → team agents/task-queue |
| Storage | `~/.conclave/` via `dataPath()` (`src/config/instance.ts`) | new paths MUST use `dataPath()` |
| Bind | `127.0.0.1` default | LAN bind needs `CONCLAVE_PASSWORD`; or `tailscale serve` |

### Terminal WebSocket protocol (what the Android client implements)

```text
server → client  {"t":"o","d":"<ansi>"}   output (8 ms batches, DEC 2026 sync markers)
                 {"t":"c"}                clear
                 {"t":"r"}                refresh: re-fetch GET /api/sessions/:id/terminal
                 {"t":"ia","seq":N}       input ACK
                 {"t":"zc","c":C,"r":R}   resize confirm (adopt these dims)
client → server  {"t":"i","d":"...","seq":N,"cid":"..."}   input (seq/cid optional, exactly-once)
                 {"t":"z","c":C,"r":R,"f":false}          resize
close codes      4003 forbidden · 4004 no session · 4008 too many (max 5/session) · 4010 superseded
```

Ping every 30 s; pong within 10 s or the socket is terminated.

## The reference agent designs to port (from reference scan, verify while porting)

- Memory: `tools/memory_tool.py`, `tools/memory_tool_store.py`. MEMORY.md (≈2200 chars) + USER.md (≈1375 chars),
  entries split by `\n§\n`, frozen snapshot injected at session start.
- Session search: SQLite FTS5, BM25, no LLM (`tools/session_search_tool.py`).
- Learning loop: `agent/background_review.py` (post-turn "save memory/skill?" review), `agent/curator.py`.
- Skills: `<skills>/<category>/<name>/SKILL.md` + YAML frontmatter; staged loading (list → view) in `tools/skills_tool.py`.
- Persona: `SOUL.md`, loaded with AGENTS.md by `agent/prompt_builder.py` with an injection scan.

## Our additions (planned)

- `~/.conclave/agents/<id>/{SOUL.md,MEMORY.md,USER.md,skills/}`: what an agent knows, as markdown files people
  can read and edit (the CLAUDE.md / AGENTS.md / SKILL.md convention).
- `~/.conclave/conclave.db` (SQLite via `node:sqlite`, `src/agents/conclave-db.ts`): agent profiles, the session →
  agent map, org chart, tasks, meetings, workspaces, chat (with FTS5 search), quota config, hub members and the
  learned feed. WAL, 0600. The first open imports the older JSON files and moves them to `imported-<stamp>/`.
- `~/.conclave/agents.db`: the session search index (`session-index.ts`), kept separate.
- Memory injection: written into the session workspace instruction file each CLI reads (CLAUDE.md / AGENTS.md)
  at session start, reusing `src/templates/claude-md.ts`.
