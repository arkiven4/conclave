# Brainstorm log

## P1: Android client (2026-11-29). APPROVED

**Goal:** a native app on a 2 GB tablet that lists sessions and opens a live terminal, with no backend change.

| Option | Pros | Cons |
|---|---|---|
| A. Compose UI + Termux `terminal-view` (AndroidView) | real VT100/xterm emulator, battle-tested on low-end phones, Apache-2.0 | View/Compose interop; lib is published via JitPack |
| B. Compose + xterm.js in a WebView for the terminal only | same renderer as the web UI | WebView costs 100+ MB, which defeats the point |
| C. Hand-written ANSI renderer | no deps | huge, and breaks on Claude's TUI |

**Recommendation:** A. Networking with OkHttp (WebSocket + SSE) and kotlinx.serialization; no Retrofit, Hilt or Room yet.
minSdk 26, single `app` module.

**Open questions**
1. Tablet Android version? (sets minSdk)
2. Connect over Tailscale IP + `CODEMAN_PASSWORD`, or `tailscale serve` HTTPS name?
3. Build on this PC: install Android SDK cmdline-tools + JDK 21 (current JDK 27 is too new for the Android Gradle Plugin).

**Decisions (human, 2026-11-29)**
1. Tablet: Huawei MatePad T10s, Android 10 (API 29), **no Google Mobile Services**. So minSdk 29, no Firebase/FCM,
   no Play-only libraries. Live updates come from SSE while the app is open.
2. Auth: sign in once, then a saved token valid for about a month. Implemented server-side as **device tokens** (below).
3. Option A approved: "lightweight and functional".

### Device tokens (implemented in the fork)

- `POST /api/auth/device-tokens {label}` with Basic auth returns `{token: "cmdt_…", id, expiresAt}`, shown once.
- Every request then sends `Authorization: Bearer cmdt_…`, REST and the WebSocket upgrade alike.
- 30-day fixed expiry, no sliding window. A token cannot mint another (403), so it cannot outlive its expiry.
- The server stores only the SHA-256, in `~/.codeman/device-tokens.json` (0600). Tokens survive restarts.
- Single-user: each token is bound to `CODEMAN_PASSWORD`, so changing the password revokes all tokens.
  Multi-user: bound to the user and revoked with their sessions.
- `GET /api/auth/device-tokens` lists them; `DELETE /api/auth/device-tokens/:id` revokes one.
- Why not JWT: it cannot be revoked without a denylist, and the signing key would need storing anyway.

---

## P2: Persistent agents, memory, skills (2026-11-29). APPROVED (decisions at the end)

**Goal:** an *agent* (name, role, personality, memory, skills) that outlives sessions and CLIs. A new session
starts already knowing what earlier sessions learned. Design ported from Hermes Agent
(`code_reference/hermes-agent`, MIT) to TypeScript inside the fork. Hermes itself is never run.

### Concepts

| Thing | Lives | Lifetime |
|---|---|---|
| **Agent** | `dataPath('agents/<id>/')` | permanent until you delete it |
| **Session** | Codeman session (tmux pane), now with `agentId` | one working stint |
| **Provider** | the agent's preferred CLI (claude / codex / …), changeable | — |

### Storage (files first, like Hermes: human-readable, editable, git-able)

```text
~/.codeman/agents/
  USER.md                       shared: facts about YOU, used by every agent (cap 1375 chars)
  <agent-id>/
    profile.json                name, role, avatar, preferredCli, preferredHost, review settings, permissions
    SOUL.md                     personality / operating principles (you write it)
    MEMORY.md                   agent's own notes, entries split by "\n§\n" (cap 2200 chars)
    skills/<name>/SKILL.md      YAML frontmatter (name, description, status, version) + body
    skills/<name>/.versions/    every previous version (undo)
    review-state.json           turn counters, last review, curator state
~/.codeman/agents.db            SQLite FTS5 index (built-in node:sqlite, verified; no new dependency)
```

The caps come from Hermes. They force the agent to consolidate instead of hoarding, and they keep the prompt small,
which matters for weaker models. Writes go through one serialized writer (temp file + rename), like Codeman's other stores.

### How an agent's knowledge reaches a session

At session start, Codeman builds a **frozen snapshot**: SOUL + MEMORY + USER + the skill *index* (names and
descriptions only, staged loading like Hermes). It is frozen so the CLI's prompt cache stays valid. Writes made during the
session land on disk and appear in the next session's snapshot.

How it is delivered depends on the CLI and is declared as registry capability data (Codeman forbids `if (cli === …)`):

| CLI | Delivery | Status |
|---|---|---|
| claude | `--append-system-prompt` (engine value already exists for the Discord hint; merge the two) | verified flag exists |
| codex | config override at launch, or first-prompt fallback | to verify in implementation |
| others | first prompt typed into the pane, marked as context and not instructions | works for any CLI |

Memory is wrapped as **data, not instructions** (Hermes `memory_context.py` fences), and every piece passes the injection scan first.

### What the agent can do (MCP tools, added to `codeman mcp`)

`memory_add / memory_patch / memory_remove`, `user_note_add`, `skill_list / skill_view / skill_create / skill_patch`,
`session_search`. The MCP server already knows which session calls it (`CODEMAN_SESSION_ID`), which gives it the
agent, so **an agent can only write its own memory**. Writing USER.md and creating skills can each be switched off
per agent (`permissions.writeMemory`, `permissions.writeSkills`). That covers "strong model curates, cheap model executes".

### Learning review: TWO modes, as requested

**When it runs** (per-agent setting `review.timing`):

| Mode | When | Like Hermes? |
|---|---|---|
| `perTurn` | after a turn ends, every N user turns (default **10**, Hermes's `nudge_interval`), only if the turn did real work (tool calls) | yes |
| `sessionEnd` | once, when the session closes or has been idle for 15 min | coarser, cheapest |
| `off` | never automatically; `/learn` still works | — |

**How it runs** (picked automatically from what the CLI supports, best first):

1. **Fork** (claude, codex). Codeman runs a headless *copy* of the conversation with the review prompt:
   `claude -p --resume <id> --fork-session` / `codex exec fork <id> "<prompt>"` (both flags verified on this PC).
   The copy sees the full context (served mostly from cache, so it is cheap), the real session is untouched, and the user sees
   nothing. This is exactly Hermes's `background_review.py` "fork".
2. **Stop-hook nudge** (claude only, alternative). Codeman's existing Stop hook answers `{"decision":"block","reason":"<review prompt>"}`,
   so Claude does the review *inside* the live session before it goes idle. Visible in the chat, no extra process.
   Guarded by Claude's `stop_hook_active` flag, so it can never loop.
3. **Typed nudge** (any CLI). When the session goes idle, Codeman types the review prompt into the pane. Visible and universal.
4. **Transcript review** (fallback). A one-shot call on a summarized transcript, for CLIs that cannot resume.

`review.model` can pin a cheaper model for forks (Hermes `background_review.model`). Each review is capped:
max one in flight per agent, a daily review budget, and no reviews while a usage limit is paused.

### The 7 additions from the Hermes comparison

| # | Feature | Our version |
|---|---|---|
| 1 | **Curator** | When idle (default every 24 h of inactivity), a review fork merges duplicate skills, archives unused ones, rewrites vague ones. **Never deletes** (archive only); pinned skills are never touched (Hermes `curator.py` invariants). |
| 2 | **`/learn`** | `POST /api/agents/:id/learn {source}`: a folder, a URL, pasted notes, or "what we just did" (a session id). Runs as a review fork with Hermes's authoring rules (`learn_prompt.py`); large sources get a lean `SKILL.md` index plus a `references/` folder. Result is a *draft* skill. |
| 3 | **Injection scan** | Every memory entry, skill and SOUL is scanned before it is stored and before it is injected (port Hermes's patterns: "ignore previous", hidden Unicode, exfiltration URLs, credential paths). A hit is rejected with the reason. |
| 4 | **Skill versions** | Every edit snapshots to `.versions/<n>.md` with who changed it (you, the agent, the curator) and why. `GET .../history`, `POST .../revert`. |
| 5 | **Insights** | Per agent: sessions, tokens, cost (summed from Codeman's existing per-session counters), skill use counts, reviews run. `GET /api/agents/:id/insights`. |
| 6 | **Learning graph** | API now: `GET /api/agents/:id/graph` returns skill nodes, memory nodes and their links (declared `related_skills` plus keyword overlap, like Hermes `learning_graph.py`). The picture itself is drawn in P4. |
| 7 | **External memory plugins** | Interface only: `MemoryProvider { search(query) }`, with the built-in FTS5 as the one implementation. Semantic search (local embeddings, mem0, …) plugs in later without touching callers. |

### Skill lifecycle (safety)

```text
draft  ──you approve──▶  active  ──curator, unused──▶  archived
  ▲                        │
  └── agent/curator edit ──┘   (an edit to an active skill makes a new draft version; the active one stays until approved)
```

Agent-made skills **never** gain extra permissions; they are text only. Optional: auto-approve skills the
curator edits on agents you trust (`permissions.autoApproveSkills`, default off).

### API (all under the existing auth: device token or password)

`/api/agents` CRUD · `POST /api/agents/:id/sessions` (start a session as this agent, on its preferred CLI and host) ·
`/api/agents/:id/memory` (GET/PUT/DELETE an entry) · `/api/agents/:id/skills[/:name[/approve|/revert|/history]]` ·
`/api/agents/:id/learn` · `/api/agents/:id/search?q=` · `/api/agents/:id/insights` · `/api/agents/:id/graph` ·
`GET/PUT /api/agents/user-profile`. UI for these: Codeman web UI first (simple panels), Android later.

### Build order (each step testable)

1. Agent store + profile CRUD + `agentId` on sessions + start-session-as-agent.
2. Snapshot builder + injection scan + claude delivery (`--append-system-prompt`), then first-prompt fallback.
3. MCP memory and skill tools with the per-agent write gate.
4. FTS5 session search (index transcripts Codeman already reads).
5. Review modes: fork (claude, codex), Stop-hook nudge, typed nudge.
6. Skills lifecycle + versions + `/learn` + curator.
7. Insights + graph API + provider interface.
8. Web UI panels.

### Verification

- Unit: store caps and `§` parsing, injection scan cases, skill state machine, version revert, FTS ranking.
- Integration (real server, as in P1): create an agent, start a claude session, tell it a fact, end the session, start a new one,
  and check the fact is in the snapshot (AGENTMEET.md acceptance 12-14). Switch the agent to codex and check the same memory arrives.
- Review fork: run against a real claude session and check that MEMORY.md changed while the live transcript did not.

### Open questions for the human

1. **USER.md shared by all agents** (they all learn about you once), or per agent? Recommendation: shared.
2. **Default review mode** for new agents: `perTurn` via fork (closest to Hermes, uses some tokens) or `sessionEnd` (cheapest)?
   Recommendation: `perTurn` every 10 turns via fork.
3. **Which model reviews?** The same model as the session (better judgement) or a cheaper one (saves quota)?
   Recommendation: same model by default, overridable per agent.
4. **Skill approval:** approve every agent-made skill by hand (safest), or auto-approve curator edits to already-approved skills?

### Decisions (human, 2026-11-29)

1. USER.md is **shared** by all agents.
2. Default review: **fork, every 10 user prompts**. Stop-hook mode is selectable per agent for users who want to see each save.
3. Review uses the **same model** as the session; overridable per agent.
4. Skills are **auto-approved, with notification**: a "What agents learned" feed (web UI), plus Codeman's
   existing push/webhook/Discord notification, and one-click revert. A skill that fails the injection scan is
   never auto-approved (it stays a draft with the reason).

### Gaps vs AGENTMEET.md found on review, now IN scope

- **Project memory**: `~/.codeman/agents/projects/<case>/PROJECT.md`, shared by agents working in that case (cap 2200).
- **Episodic memory**: each review also writes a short session summary (decisions, failures, outcome) into the FTS index.
- **Provenance**: every memory entry stores `{session, time, writer: agent|review|curator|human}`.
- **Retention**: session summaries expire after `retentionDays` (default 90) unless pinned.
- **Failure lessons**: the review prompt asks what went wrong and how to avoid it; saved as a skill "Pitfalls" section or as memory.
- **Shared skill library**: `~/.codeman/agents/_shared/skills/`; an agent's approved skill can be shared, and others see it in their index.
- **Import/export**: a skill as a folder or zip; imports are scanned and start as drafts.

Deferred to P3 (needs the org chart and tasks): organizational memory, task history, organizational relationships.

### Second Hermes audit (module-by-module, 2026-11-29)

- **Added to P2: secret redaction** (port `agent/redact.py`). Every memory entry, session summary and skill is
  redacted (API keys, tokens, passwords, private keys) before it is stored, so a review can never persist a secret
  and re-inject it into later sessions. Runs alongside the injection scan.
- **Open, human to decide: verification guard** (port `agent/verification_stop.py` + `verification_evidence.py`).
  A Stop-hook policy: if the agent tries to finish right after editing code without fresh test/build evidence,
  it gets one bounded follow-up asking for evidence. Never runs checks itself. Pairs with Codeman's Ralph Loop.
- **Autonomous loop = Codeman's existing Ralph Loop** (Hermes `goals.py` is the same idea). P2 adds only
  "start this agent with a goal": start session as agent plus Ralph Loop on.
- Deferred: emergency stop (P3/P5), iteration budgets (P3), Mixture-of-Agents (P4 meeting modes).
- Not needed or skipped: see the chat comparison; same reasons as the first audit (CLI or Codeman already does it, or security).

### Decision (human, 2026-11-29): all "Need adding" items are IN

| Item | Phase | Our version |
|---|---|---|
| Secret redaction (`agent/redact.py`) | **P2** | redact keys/tokens/passwords/private keys before any memory, summary or skill is stored |
| Verification guard (`agent/verification_stop.py`, `verification_evidence.py`) | **P2** | Stop-hook policy, per agent (`guards.verify`, default ON for coding agents): finishing right after code edits without fresh test/build evidence earns ONE follow-up asking for evidence. Never runs checks itself; bounded by `stop_hook_active` so it cannot loop. Claude first (hook); other CLIs get it as a typed nudge. |
| Goals / autonomous loop (`hermes_cli/goals.py`) | **P2** | `POST /api/agents/:id/sessions {goal, finishLine, maxIterations, deadlineMinutes}` = start as agent plus Codeman's Ralph Loop (`completionPhrase` = finishLine, `maxIterations` reused). Only `deadlineMinutes` is new: it stops the loop at the wall-clock limit. |
| Emergency stop (`agent/estop.py`) | **P2** (basic), P3 (extended) | P2: `POST /api/agents/estop` pauses every agent's autonomous work: Ralph loops off, review forks cancelled, no new agent sessions until resumed. Running panes are NOT killed, so nothing is lost and you resume with one call. P3 extends it to block new delegations. |
| Iteration budget / deadlines (`iteration_budget.py`, `deadline.py`) | P2 (goals), **P3** (delegation) | P2: per-goal `maxIterations` + `deadlineMinutes`, plus a daily review budget. P3: per-delegation depth, timeout and task budget. |
| Kanban + subagent delegation (`tools/kanban_tools.py`) | **P3** | task board modelled on Hermes kanban: create, claim, block, comment, complete, heartbeat, link. |
| Mixture of Agents (`agent/moa_loop.py`) | **P4** | a meeting mode: several agents (different CLIs or models) answer the same question, then one merges the answers. |

### P2 build order (updated)

1. Agent store + profile CRUD + `agentId` on sessions + start-session-as-agent.
2. Snapshot builder + **injection scan + secret redaction** + claude delivery, then first-prompt fallback.
3. MCP memory and skill tools with the per-agent write gate.
4. FTS5 session search + episodic session summaries.
5. Review modes (fork, Stop-hook, typed nudge) + **verification guard** (same Stop-hook path).
6. Skills lifecycle (auto-approve + notify + revert) + versions + shared library + import/export + `/learn` + curator.
7. **Goals** (agent + Ralph Loop + deadline) + **emergency stop**.
8. Insights + graph API + provider interface.
9. Web UI panels.

### Hermes audit 3: every module group (2026-11-29)

All 367 groups (`agent/`, `tools/`, `hermes_cli/`) plus plugins/gateway/cron/skills now have one verdict each in
`docs/agentmeet/HERMES_COVERAGE.md` (checked by script: no group unlisted). New items this pass:

| Item (Hermes source) | Phase |
|---|---|
| Seed an agent from an existing CLAUDE.md / AGENTS.md / Claude auto-memory, read only (`hermes_cli/agent*`, `foreign*`) | P2 |
| Agents store included in backup/export (`hermes_cli/backup`) | P2 |
| Project verify recipe: `verify:` line in PROJECT.md, used by the verification guard (`hermes_cli/verify`) | P2 |
| Optional starter skills: hand-picked from Hermes bundled `skills/` (MIT), reviewed, imported as drafts | P2 (optional) |
| Delegated workers in their own git worktree (`tools/subagent_worktree`) | P3 |
| Cross-host agent membership (Hermes RoomLink/A2A); ours over SSH + MCP | P3 |
| Approval-history allowlist suggestions (`hermes_cli/approvals` suggest) | P5 |

### Budget mode (human approved, 2026-11-29)

Human's setup: Claude/Codex for ~2 months, then a Google AI subscription (~Rp 80k/month, small weekly quota) plus a
local Qwen 3.6 on the laptop (up to 128k context). Scarce premium quota → premium model orchestrates, local model works.

| Item | Phase |
|---|---|
| Context budget per agent: snapshot (memory + skill index) scaled to the model's context and the agent's `budget` setting | P2 |
| Reviews and curator may run on a different model/CLI (e.g. local Qwen) than the session: `review.cli` / `review.model` | P2 |
| Premium manager, local workers: manager plans, splits and checks; workers do token-heavy work | P3 |
| Short structured results: workers return `{status, summary, files, evidence}`, never their full log | P3 |
| Quota-aware routing: past a usage threshold, new tasks go to local agents + notification | P3 |

Notes:
- Google consumer accounts: Codeman marks Gemini CLI enterprise-only since the June 2026 cutover; the consumer path is
  **Antigravity (`agy`)**, already a Codeman mode. To verify with the human's account when we get there.
- Codeman reads real quota only for Claude, Codex and Copilot. For Google, routing must use our own counter
  (turns/tokens per week from Codeman's session counters) against a limit the human sets.
- Local Qwen via Codeman Custom Model Endpoints (OpenCode or Pi → OpenAI-compatible llama-server). Local workers get
  few MCP tools and the verification guard on, since small models are weaker at tool calls.

### Decision (human, 2026-11-29): Google AI plan runs through Antigravity (`agy`)
Audit-3 items confirmed in scope (as listed above).

## P2 result (2026-11-29)

Steps 1-9 built and committed on `agentmeet`. Acceptance check passed on a dev server (`CODEMAN_INSTANCE=agentdev`):
- **claude:** told "my dog is called Biscuit" → saved to USER.md by `memory_add` → session closed → new session answered `Biscuit`.
- **agy:** answered `BISCUIT-OK` from the snapshot. Saving needed MCP tools, but agy reads MCP only from its user-level
  config. Human decision: opt-in registration (`POST /api/agents/cli-mcp`, Agents panel checkbox, config backed up to
  `mcp_config.json.agentmeet-bak`). After that, agy saved "my cat is called Miso" (one tool-approval prompt in agy),
  and a new agy session answered `MISO-OK`.
- Note: agy has no stop hook, so `wait=idle` fires mid-turn. Use `wait-output` markers for agy.
- **codex** (0.165, GPT-6-Luna; the configured `gpt-6.2-sol` is refused on a ChatGPT login): MCP per launch via
  `--config mcp_servers.agentmeet.{command,args,env_vars}`, `~/.codex/config.toml` untouched. `env_vars` is needed:
  codex gives an MCP server none of its env. Saved "parrot Kiwi", new session answered `KIWI-OK`.
- **opencode** (1.19.5, free `opencode/deepseek-v4.1-flash-free`; `qwen4-max-free` answered "Model is unavailable"):
  MCP via the per-launch `OPENCODE_CONFIG_CONTENT`. Saved "hamster Pip", new session answered `PIP-OK`.
- Found on the way: an agent PATCH reset omitted fields to their zod defaults (fixed, `2d42911e`).
- **Turn-end signal for every CLI** (human decision 2026-11-29; `e955490f`): agent sessions of codex (per-launch
  `hooks.Stop` + `--dangerously-bypass-hook-trust`), agy (`<workspace>/.agents/hooks.json`) and opencode
  (`<workspace>/.opencode/plugin/`) post `stop` to `/api/hook-event`, so `wait until=stop` works like claude
  (measured: stop 2.5-3.3 s after a one-word reply on all three). Markers are no longer needed; P3 waits use it.

## P3: Organization + delegation (2026-11-29). Questions answered, waiting for human OK to build

Goal: a manager agent hands work to other agents (another CLI, another host), watches it, and gets back a short,
structured result. Nothing recurses out of control, and premium quota is spent on planning and checking, not grinding.

### What we reuse (no rebuild)
| Need | Codeman / P2 piece |
|---|---|
| Start a worker session | `POST /api/agents/:id/sessions` (P2: snapshot, MCP, agent map), quick-start for remote/docker cases |
| Worker on another host | remote SSH cases (`remote-hosts.json`, `buildSshConnectionArgs`); the worker pane runs there, Codeman stays the hub |
| Worker in own checkout | case worktrees (`git-worktrees.ts`, `<repo>/.claude/worktrees/<name>`) |
| Wait for a worker | wait primitives (`stop` for claude, `wait-output` marker for the rest) |
| Tail a worker | it is a normal Codeman tab: terminal, tile grid, lineage line (`parentSessionId`) |
| Stop everything | P2 e-stop (extended below) |
| Quota | plan-usage telemetry (claude statusline, codex poll, copilot) + our own counter |

Not reused: the Orchestrator loop (goal→phases engine for one session family). Delegation is agent-to-agent tasks, a
different shape; keeping it separate avoids touching the orchestrator's state machine. Can be wired later as
"orchestrator phase = delegated task".

### 1. Org chart (`agents/_org.json`, one serialized writer)
```json
{ "version": 1,
  "nodes": { "research-mgr": { "reportsTo": "human", "responsibilities": "...",
             "canDelegateTo": ["ml-eng", "qa"], "approvalNeeded": ["merge", "spend>2usd"],
             "escalateTo": "human" } },
  "peers": [["ml-eng", "data-sci"]] }
```
- `reportsTo` makes the tree (one parent, `human` is the root; cycles refused on write). Default delegation = own
  subordinates + listed peers; `canDelegateTo` overrides. Anything else is refused by the server, not by prompt.
- The org slice (role, boss, reports, who it may delegate to, escalation) goes into the agent's snapshot.
- Org edits are human only (header rule as estop/backup). CLI stays an agent property, never a role property (§8).
- UI: an Organization section in the Agents panel (tree list, edit boss / delegates). Visual org chart waits for P4.

### 2. Tasks (`agents/_tasks/<taskId>.json` + `_tasks/index.jsonl`)
```text
task { id, parentTaskId?, rootTaskId, depth, from (agentId, sessionId), to (agentId), host?, worktree?,
       title, brief, acceptance, status, attempts, maxAttempts, deadlineAt, budget {turns, usd, tokens},
       workerSessionId?, result?, history[{at, event, by, note}] }
status: queued → running → review → done | failed | cancelled | blocked
```
- Kanban = these statuses as columns (board in the Agents panel + `GET /api/tasks?board=1`). No separate kanban store.
- Ownership: only `from` (or the human) may revise/cancel/accept; only the worker session may report on it.
- Duplicate guard: `(from, to, hash(title+brief))` open task → return the existing id, never a second worker.
- Depth limit: `depth ≤ maxDepth` (default 2). A worker's own `delegate_task` gets `parentTaskId` = its task.
- Retry: `failed` with `attempts < maxAttempts` (default 1) → manager may `retry_task`; never automatic loops.
- Timeout: the P2 goal watcher pattern (30s tick) marks `deadlineAt` overdue tasks `failed:timeout` and stops the worker.

### 3. Delegation MCP tools (added to `codeman mcp`, gated per org)
`list_agents` (only those I may delegate to, with role/CLI/host/load), `delegate_task`, `task_status`, `task_result`,
`revise_task` (follow-up instruction → typed into the worker), `cancel_task`, `escalate` (to boss or human:
notification + task `blocked`), `report_result` (worker side), `list_my_tasks`.
- `delegate_task(to, title, brief, acceptance?, host?, worktree?, wait?)` starts the worker as that agent, sends the
  brief with the task id + the result contract, returns `{taskId}`; `wait` long-polls up to 45s (MCP timeout rule).
- Parallel work = several `delegate_task` calls, then `task_status` on each. No fan-out tool.
- Every call carries the session id (pane env), resolved server-side to `(agent, task)`; a forged id = 403.

### 4. Structured results (budget mode)
Worker must end with `report_result({status: done|failed|blocked, summary ≤ 1500 chars, files[], evidence[]})`.
`evidence` = commands run + outcome (the P2 verification guard checks there is some). The manager reads this, never the
full log; the full log stays in the worker's Codeman tab for the human. If a worker ends without reporting (agy, no
stop hook), the task goes to `review` with the last-response text cut to the same 1500 chars.

### 5. Worktree workers
`delegate_task(..., worktree: true)` on a local git case → create `.claude/worktrees/task-<id>` through the existing
worktree routes, start the worker there. Result `files` are relative to it; merging stays a human/manager action
(`approvalNeeded: merge`). Removed (no `--force`) when the task is accepted or cancelled, only if clean.

### 6. Cross-host: hub + members (human decision 2026-11-29, replaces "remote workers via ssh, no MCP")
Every computer runs Codeman. ONE is the **hub** (holds `agents/`: profiles, memory, skills, org, tasks, quota,
search index). The others run in **member mode** (`CODEMAN_HUB_URL` + a member token): they run sessions locally and
keep no agent data of their own. Single store, so nothing is synced or merged.

- **Connection is member → hub only** (outbound HTTPS over Tailscale/LAN; works behind NAT, no port opened on the
  member). The member long-polls `GET /api/hub/jobs?wait=` (same parking pattern as the agent inbox) for
  "start agent X, task T, folder F, CLI C". The hub never connects to a member.
- **Auth:** each member has its own token (P1 device-token store, revocable, admin-issued, shown once). Hub routes
  for members accept only member tokens, scoped to that member's id. Tokens stored 0600 under `dataPath()`.
- **Member allowlist (local, the hub cannot widen it):** which CLIs and which folders the hub may use, in
  `member.json` on the member, edited in its own Settings. A job outside it is refused and reported to the hub.
- **Session on a member:** the member starts the CLI in its own tmux exactly like a local agent session today
  (snapshot, MCP, turn-end hook all local). Its memory/skill store is a **hub proxy**: `MemoryProvider`-style switch
  for memory, skills, and snapshot reads, every call one HTTPS request to the hub. Turn-end `stop` and the task
  result are forwarded to the hub.
- **Transcripts:** at session end the member posts the transcript to the hub (`POST /api/hub/transcripts`, size
  capped) so review, search and insights work. It is conversation content: stored on the hub like local transcripts'
  derived data (0600, never in `/api/search` raw). `shortcut: whole transcript sent, trim to review fields if size hurts.`
- **Hub offline:** the member keeps the last snapshot per agent (read-only). Sessions still start with memory; any
  write fails with "hub unreachable" and is NOT queued (a queue would need merging).
- **Safety:** member refuses all jobs while the hub reports e-stop, and has its own local e-stop. CLI credentials
  never leave the member. The hub sees a member's CLIs and folders only as the allowlist names.
- **UI:** hub Settings → Members (issue/revoke token, last seen, CLIs, busy); member Settings → Hub (URL, token,
  allowlist, connected/offline). The Agents panel shows the host on each session and task.

### 7. Premium manager, local workers, quota routing
- Agent profile gains `tier: premium | local`. `list_agents` shows it; the snapshot tells a premium manager to plan,
  split and check, and delegate token-heavy work to `local` agents.
- Quota sources: claude statusline `rate_limits`, codex `account/rateLimits/read`, copilot quota (existing), plus
  **agy `/usage`** (human decision 2026-11-29: read the CLI's own numbers, no own counter): Codeman types `/usage`
  in an idle agy pane of that agent before a delegation, parses the per-group "Weekly / Five Hour Limit Remaining"
  percentages (Gemini group, Claude+GPT group: the group is picked from the session's model), presses Esc, caches
  the reading 10 min. Threshold per CLI in `agents/_quota.json {cli: {minRemainingPct: 10}}`. A screen that does not
  parse reads as "unknown" (never as "full"): the task is delegated and the UI says quota unknown.
  `shortcut: screen-read parser, breaks if agy changes the /usage layout; switch to an API if agy exposes one.`
- Routing rule (in `delegate_task` only, never mid-session): if the target agent's CLI is over threshold, and a
  `local` agent with the same role exists, the task goes there and the manager + human get a notification
  (`agent:taskRerouted`). Otherwise the task is `queued` with reason `quota` (Hermes `quota_hold`), not started.
- Local workers (Qwen via OpenCode/Pi custom endpoint) get only the delegation worker tools + memory_view.

### 7b. Auto-router: 3 tiers (human request 2026-11-29; no paid tier, human decision same day)
The AGENT stays, its CLI changes: memory and skills belong to the agent, so a switch keeps everything it learned.
Profile gains `cliChain: [{cli, model?, endpoint?}]` (ordered); `preferredCli` becomes the chain's first entry.

| Tier | Sources (this machine, measured 2026-11-29) | Quota known by |
|---|---|---|
| subscription | claude; codex (7% weekly left); agy Google AI Pro (Gemini group, Claude+GPT group); copilot student (default model only, 1 premium request per prompt, 200/month, used LAST) | statusline `rate_limits`; `account/rateLimits/read`; agy `/usage` screen; `copilot_internal/user` |
| free | opencode `-free` models; cursor-agent Hobby (logged in, limit unpublished); OpenRouter `:free` via Custom Model Endpoint (50/day, 1000/day after $10 lifetime purchase, 20/min) | none / none / `GET /api/v1/key` `free_model_daily_requests` |
| local | llama-server :8080 gpt-oss-20b via Custom Model Endpoint | always; one task at a time (busy = queue) |

- **Usage monitor (human request 2026-11-29): know the quota BEFORE a limit is hit.** One service polls every
  source every 10 min (setting) and on demand, caches `{cli, group, remainingPct, resetsAt, readAt}`, shows them in an
  Agents → Usage view, and the router reads only that cache:
  | Source | How (no tokens spent; a probe pane sends no prompt) |
  |---|---|
  | claude | statusline `rate_limits` from live sessions (exists); none fresh → `/usage` probe pane |
  | codex | `account/rateLimits/read` (exists) |
  | copilot | `copilot_internal/user` premium_interactions (exists) |
  | agy | `/usage` probe pane: Gemini group + Claude/GPT group, weekly + 5-hour |
  | cursor-agent | `/usage` probe pane: "Included / Auto / API % used", monthly reset |
  | OpenRouter | `GET /api/v1/key` `free_model_daily_requests` |
  | opencode free | no source: error-bench only |
  | local | `GET :8080/health` + Codeman's own busy flag |
  Probe pane: the CLI started in a hidden tmux on Codeman's socket in a probe folder under `dataPath('agents/_probe')`
  (trust dialog answered once there), `/usage` typed, screen parsed, pane killed. One probe at a time per CLI.
  A reading that does not parse is "unknown", never "full".
- **Pick (at task start):** first chain entry whose tier is allowed and whose quota is above threshold (default
  10% left). Unknown quota = try it. Tier order is the chain order; the default chain is subscription → free → local.
- **Limit hit mid-task** (per-CLI measured screen pattern, `capabilities.workDetect`-style registry data, plus the
  existing claude usage-limit parser): that CLI+model is benched until its reset time (parsed) or 30 min; the task
  restarts on the next entry with the original brief + the worker's progress so far; human notified
  (`agent:taskRerouted`). Inside free, the next free model of the same CLI is tried before the next CLI.
- **All benched:** local; local busy → task `queued` reason `quota`, never dropped.
- Bench state in memory + `agents/_quota.json` (survives restart, reset times only, no secrets).
- New CLI entry: `cursor-agent` (registry data, measured ready mark + limit pattern). Qwen and gemini skipped
  (human 2026-11-29: qwen free login closed; gemini enterprise only).
- OpenRouter key lives only in the custom endpoint store (0600, never returned), sent only to openrouter.ai.
- Measured 2026-11-29 (dev instance): endpoint `openrouter`, baseUrl `https://openrouter.ai/api` (Codeman appends
  `/v1/models`), bearer; models set by hand to the 11 free text models + `openrouter/free` (OpenRouter's own free
  picker, default), because discovery listed 433 of 475 and missed most `:free` ids. opencode on `openrouter/free`
  answered in 5.6 s; `free_model_daily_requests` went 50 → 49, usage $0. Key has a $1 credit limit.

### 8. E-stop and budgets for delegation
- E-stop also: refuses `delegate_task`, stops every `running` task's worker (status `cancelled:estop`), keeps
  `queued`. Clearing it does NOT restart workers (the human re-runs tasks).
- Per task budget `{turns, usd, tokens}` (defaults from the delegating agent's profile); the tick watcher stops a
  worker over budget → `failed:budget`. Per root task a total budget across all children.
- Global caps: `maxConcurrentWorkers` (default 4), `maxTasksPerHour` per agent (default 20).

### 9. Org memory + task history
- `agents/_org/MEMORY.md`: shared org memory (capped, same writer/scan as USER.md), written by managers only.
- Every finished task appends one row to `_tasks/index.jsonl`; `session_search` (FTS5) also indexes task title +
  brief + result summary, so "who did X before" is searchable. Insights gain `tasks {given, done, failed}`.

### API
`GET/PUT /api/org` (human), `GET /api/tasks`, `GET /api/tasks/:id`, `POST /api/tasks` (human-created task),
`POST /api/tasks/:id/{cancel,retry,accept,revise}`, `GET/PUT /api/agents/quota`. SSE: `agent:task` (any change),
`agent:taskRerouted`. All ApiResponse envelope, Zod schemas.

### Build order
1. Org store + validation + snapshot slice + Organization UI.
2. Task store + state machine (pure reducer, tested per transition) + duplicate/depth guards + API.
3. MCP delegation tools (manager + worker side) + structured result contract.
4. Watcher: deadline, budget, timeout, e-stop extension.
5. Kanban board in the Agents panel.
6. Worktree workers.
7. Usage monitor + auto-router: probe panes (claude/agy/cursor `/usage`), API readers, Usage view, OpenRouter key reader, limit-hit patterns, `cliChain`, bench store,
   cursor-agent CLI entry.
8. Hub + members: member token, job long-poll, hub-proxy store, transcript upload, member allowlist, UI.
9. Org memory + task history in search/insights.

### Acceptance (P3)
AGENTMEET §15 items 8-10, on one machine first, then two:
1. Claude manager delegates an analysis to an agy agent; agy reports `{status, summary, files, evidence}`; manager reads
   only that and delegates an implementation to a codex (or local Qwen) agent in a worktree.
2. A worker trying to delegate to an agent outside its org slice is refused; depth 3 is refused; the same task twice
   returns one id.
3. E-stop during a running delegation stops the worker; tasks show `cancelled:estop`.
4. agy weekly counter over threshold → next task reroutes to the local agent with a notification.
5. Same as 1 with the worker on computer B in member mode; the worker's `memory_add` lands in the hub's store;
   hub stopped → member session still starts with memory, a save fails clearly; revoked token → member refused.

### Decisions (human, 2026-11-29)
1. Delegation: subordinates + peers only (down and sideways; never upward, never into another manager's team).
2. `maxDepth` 2, `maxConcurrentWorkers` 4.
3. Cross-host: hub + members only; no SSH remote-case path for agents.
4. agy limit: read from agy's own `/usage`, no guessed number.
5. Router tiers: subscription → free → local. No paid tier: OpenRouter is used for `:free` models only (the
   endpoint lists only free ids; the key's $1 credit limit is a second guard).

### P3 build notes (2026-11-29, live checks deferred by the human)
All 9 steps are built and unit tested; nothing is live-tested yet. Where the build differs from the plan above:
- **cursor-agent** is a `clis.json` custom entry (`config/agentmeet/clis.cursor-agent.json`, installed into the dev
  instance), not a stock entry: run modes come from the registry at request time, so this avoids touching about 25
  files that list the modes. It has no screen patterns yet (output-silence idle). Its turn-end hook is
  `.cursor/hooks.json` `stop` (add-only), and its MCP config is `~/.cursor/mcp.json`. It runs without `--force`,
  so a worker on cursor asks before shell commands.
- **/usage parsing** for agy and cursor is generic ("N% used|left"); it must be checked against their real screens.
  Each probe is a short Codeman session named `usage-probe-<cli>` (shown as a tab for a few seconds), only for CLIs
  that some agent uses.
- **Limit hit**: Claude's own limit parser plus a generic phrase match over the worker screen's last 6 lines.
- **Hub jobs and presence are in memory**: a hub restart fails running member tasks ("worker session ended").
- **Member transcript** is the pane output tail (2 MB), not the CLI's JSONL. Review and search do not read it yet.
- **Budgets**: per task USD only (`budgetUsd`); turns/tokens, root-task totals and `maxTasksPerHour` are not built.
- **API**: `accept`/`revise` task verbs, `GET/PUT /api/agents/quota` and `agent:taskRerouted` are not built.
  Reroutes arrive as `agent:task` with change `rerouted`; quota floors are edited in `agents/_quota.json`.

### P3 acceptance results (live, 2026-11-30)
Hub on this PC (`agentdev`), member on computer B (`v-fourier-pc1`, tailnet) in member mode.
1. **Pass.** Claude manager → analyst on agy (member) reported `{status, summary, files, evidence}` (2 bugs found);
   manager then delegated the fix to a coder on opencode + OpenRouter `openrouter/free` in a task worktree; commit
   landed, `python3 test_stats.py` OK. About 2.5 min, no human step. AGENTMEET §15 items 8 and 9 covered by this run.
2. **Pass.** Out-of-slice (`lv-a` → `lv-x`) and upward (`lv-c` → `lv-a`) refused; depth 3 refused ("Hand-off chain
   too deep (limit 2)"); the same delegation twice returned one id (`duplicate: true`).
3. **Pass.** E-stop with a 3-deep running chain: all three `cancelled` reason `estop`, worker sessions stopped, a new
   task refused while on.
4. **Pass.** agy floor 60%, reading 50%: the task started on the next chain entry with reason
   `rerouted to openrouter: antigravity has 50% left (floor 60%)`, SSE change `rerouted`, and a warning toast.
5. **Pass.** Member `memory_add` lands only in the hub's `PROJECT.md`; hub stopped → `POST /api/member/offline-session`
   starts agy with the cached snapshot (it recalled the project fact) and `memory_add` fails with
   "hub unreachable (HTTP 503)"; revoked token → member status "token refused by hub", tasks to it fail.

Fixes found by the live run: agent PATCH reset omitted fields (zod defaults); opencode composer mark; agy first-prompt
banner (`'retyped'`); agy per-tool approval (persisted `permissions.allow`); opencode MCP via `OPENCODE_CONFIG` file
(custom endpoint replaced `OPENCODE_CONFIG_CONTENT`); usage probe leaked sessions and agy `/usage` screen parse;
offline member start; agent sessions refused for shell-kind CLIs; quota reroute now notifies.

Known limits:
- ~~A session started offline keeps `hubSessionId: offline`, so its saves get 403 once the hub is back.~~
  Fixed 2026-11-30 (ee9c55aa): the member asks `POST /api/hub/m/adopt` after each hello and swaps in a hub id;
  live on computer B, a save that failed with "hub unreachable" landed in the hub's store once it was back.
- agy asked once for approval before the allow-list fix; that one press was manual.

## P4: New web UI + meeting room (2026-11-30). Waiting for human OK to build

Human direction (2026-11-30): web UI first, Android later. Do NOT build on Codeman's UI; write a new
one. Codeman's UI is listed below so nothing is lost by accident.

### A. What Codeman's web UI has today (`src/web/public/`, 62 files, ~3.6 MB JS)

Column "v1" = the new UI has it in P4. "classic" = stays reachable only in the old UI until ported.
"drop" = not ported (Codeman-specific or not needed for AgentMeet).

| Area | Codeman feature (module) | v1 | Note |
|---|---|---|---|
| Sessions | tab strip / vertical rail / tab groups, Focus (`app.js`, `tab-layout-browser.js`, `tab-rail-resize.js`) | simple list | no groups in v1 |
| | live terminal, xterm + WS, link provider, scroll/history replay (`terminal-ui.js`) | yes | reuse vendored xterm + WS protocol; no local-echo overlay |
| | quick start / Run menu: case, CLI, model, effort, custom endpoint (`session-ui.js`) | yes | agent sessions only; plain sessions via classic |
| | session options modal: respawn, auto-compact/clear, keep-warm, auto-resume (`session-ui.js`, `respawn-ui.js`) | classic | |
| | tile grid (6 terminals), split pane (`tile-grid.js`, `terminal-split.js`, `terminal-tile.js`) | classic | meeting gallery replaces it |
| | Session Manager Cmd+K, unified history, resume (`session-ui.js`) | yes | = "Sessions" view (active + history) |
| | home screen, phone overview, lineage lines (`home-sessions.js`, `mobile-overview.js`, `session-lineage.js`) | drop | meeting room is the home |
| | adopt foreign tmux, reboot restore, host wake (`foreign-sessions.js`, `reboot-restore-ui.js`, `host-wake-ui.js`) | classic | |
| Files | file browser, preview (md/xlsx/video/html-view), edit, delete (`panels-ui.js`, `spreadsheet-*`) | classic | |
| | git status + fetch, edit history (`git-status-ui.js`, `edit-history-ui.js`) | classic | |
| Agents (Codeman) | subagent panel + floating windows, agent teams, ultracode, Ralph, orchestrator (`panels-ui.js`, `subagent-windows.js`, `ultracode-*`, `ralph-panel.js`, `orchestrator-panel.js`) | classic | ours replace orchestrator |
| | approvals inbox (`approvals-ui.js`) | yes | tile "needs approval" badge + inbox list |
| | notifications: tab badge, title, sound, web push (`notification-manager.js`, `sw.js`) | badge + toast | push later |
| | cron jobs, respawn presets, Read My Mind, web tabs, worktrees (`cron-ui.js`, `readmymind-ui.js`, `webview-tabs.js`) | classic | |
| | project insights, monitor, search, token stats, away digest, run summary | classic | search later |
| Cases | create / clone / link / rename case (`session-ui.js`) | pick only | create via classic |
| Settings | app settings, tunnel/QR, lifecycle log, config backups, CLI mgmt, MCP sync, Discord, webhook (`settings-ui.js`) | classic | v1 Settings = link to classic + ours |
| | multi-user admin (`admin-ui.js`) | classic | |
| | local model on Mac, voice input, gesture, skins/fonts, i18n (`local-model-ui.js`, `voice-*`, `gesture/`, `i18n.js`) | drop/classic | English only in v1 |
| Mobile | keyboard accessory, IME fixes, swipe (`keyboard-accessory.js`, `mobile-*`, `input-cjk.js`, `terminal-ios-*`, `terminal-keycode229-*`) | drop | Android app covers tablets |
| Ours (P2/P3) | agents panel: list/create, memory, skills, goals, learned, usage, e-stop, backup, org, tasks (`agents-ui.js`) | yes | rebuilt as views, then removed from classic |

Classic UI: see section G (not shipped in the end product; a dev-flag reference until replaced).

### B. New UI: views (AGENTMEET §11)

Meeting Room (home) · Agents · Organization · Sessions · Tasks · Hosts · Memory · Skills · Settings.
All data comes from existing routes (`/api/agents*`, `/api/org`, `/api/tasks*`, `/api/sessions*`,
members, `/api/events` SSE). New server code only for meetings (section D).

### C. Tech options

| | Option | For | Against |
|---|---|---|---|
| 1 | Plain ES modules + DOM, no deps | zero supply chain | hand-written re-render; grows like Codeman's 580 KB app.js |
| 2 | **Preact + htm, vendored, no build step** | ~13 KB, components + state, no bundler, loads fast on the 2 GB tablet | two pinned deps |
| 3 | React/Vue/Svelte + Vite | biggest ecosystem | build step, hundreds of dev deps, heavier |

Recommendation: **2**. Pinned versions, `npm install --ignore-scripts`, files copied into `vendor/`
by `scripts/build.mjs` like xterm today. xterm.js is reused for the terminal.

Paths: new UI at `/` and classic at `/classic/`, or new at `/meet/` and classic stays at `/`.
Recommendation: new at `/meet/` during P4 (zero risk to classic, no base-path changes), swap to `/`
when it covers daily use.

### D. Meeting coordinator (server, `src/agents/meeting*.ts`)

- **Model**: `agents/_meetings/<id>.json` (one serialized writer, same pattern as tasks):
  mode, topic, participants (agent ids), moderator, state `draft|running|paused|ended`, round,
  limits, transcript, summary, decisions.
- **Turn delivery**: the coordinator types a short turn prompt into the agent's own live session
  (started if needed, same `startWorker` path as delegation) with the topic, the rolling summary
  and the last few turns. The agent answers through a new MCP tool `meeting_say({text, pass?})`,
  like `report_result`. No screen scraping.
- **Turn order per mode**: standup = round robin, 1 round; brainstorm = round 1 all at once
  (independent ideas, no anchoring) then round robin; debate = alternating sides; technical review /
  research = round robin with the moderator closing; planning = ends with tasks; free = moderator
  picks the next speaker.
- **Moderator**: an agent (it gets a `meeting_next(agentId)` / `meeting_end` tool) or "coordinator"
  (plain round robin, no extra LLM cost). Default: coordinator.
- **Loop + context limits**: max rounds (default 3), per-turn char cap (default 2,000, longer text
  cut), per-turn timeout (default 5 min, then skipped), meeting wall-clock cap, all-pass ends it,
  e-stop ends it. The prompt carries the rolling summary + last N turns only, never the whole
  transcript; the summary is rewritten after each round by the moderator, or by the cheapest
  available agent when the coordinator moderates.
- **Controls**: create, invite/remove, start, pause, resume, end, broadcast instruction, private
  instruction (goes into that agent's next turn only), summary, "make tasks from decisions" (uses
  `delegate()` so org rules, depth and e-stop all apply).
- **Events**: one SSE event `agent:meeting` with `change`, like `agent:task`.
- **Tile state** (from what we already have): online/offline (session alive / member connected),
  working (workDetect), speaking (holds the turn), approval (approvals inbox item), error (task
  failed / pane exited), current task (task-store).

### E. Build order (each step testable)

1. Vendor Preact+htm; `/meet/` shell: login reuse (cookie), SSE client, router, nav.
2. Agents, Organization, Tasks, Memory, Skills views over existing routes (port `agents-ui.js`).
3. Sessions view + terminal component (xterm over the WS); agent panel (terminal + tasks + memory +
   skills + org + host + usage).
4. Meeting store + coordinator + `meeting_say`, unit tested with fake sessions.
5. Meeting Room gallery + controls + transcript; live acceptance with 4 agents.
6. Hosts view (members + remote hosts), Settings view (links to classic).

### F. Acceptance (P4)

1. Four agents (claude, agy on computer B, opencode, codex or copilot) as tiles; states change live.
2. A standup with 4 agents ends by itself within its limits; transcript + summary saved.
3. A brainstorm's round 1 runs in parallel; a planning meeting turns decisions into tasks that obey
   org rules.
4. Pause, private instruction and e-stop work mid-meeting.
5. Click a tile: the real terminal of that agent, typing works.
6. Classic UI still works unchanged.

### G. Identity: AgentMeet is its own project, not a Codeman fork (human, 2026-11-30)

The new UI is a remake. The project is **inspired by and takes reference code from** Codeman (server
core), Hermes Agent (memory, skills, learning loop) and Agent Standup (meeting UI); it is not a fork
of any of them. So the name changes everywhere a user sees it.

Licence: all three are MIT. Copied code keeps its copyright line. One `THIRD_PARTY_NOTICES.md`
lists Codeman, Hermes Agent and Agent Standup with their MIT texts, and the README says "inspired by".
This is required by MIT and is not optional.

What carries the name today, and the proposal:

| Surface | Today | Proposal | Cost / risk |
|---|---|---|---|
| Product name in UI, README, docs, page title, PWA manifest | Codeman | AgentMeet | low (new UI is ours anyway) |
| npm package / bin | `aicodeman`, `codeman` | `agentmeet`; bin `agentmeet` (+ `codeman` alias for one release?) | low |
| MCP server name agents see | `codeman mcp`, server `agentmeet` already | `agentmeet mcp` | low; CLI registrations re-written once |
| Env vars | `CODEMAN_*` (~100 names: password, port, instance, API URL, MUX, …) | `AGENTMEET_*`, reading `CODEMAN_*` as a fallback | medium: every pane exports them, hooks and skills read them |
| Data dir / tmux socket | `~/.codeman`, `tmux -L codeman` | `~/.agentmeet`, `tmux -L agentmeet` | medium: one-time move of data; live sessions do not survive the move |
| HTTP headers, cookie | `X-Codeman-*`, `codeman_session` | `X-AgentMeet-*`, `agentmeet_session` | medium: Android app + member protocol change together |
| Code identifiers, file names (`CodemanApp`, `codeman-*`) | Codeman | leave; rename only what we touch | none |
| Upstream remote / git history | Codeman history kept | keep history (provenance), drop the `upstream` merge plan | upstream merges stop being easy (accepted by "not a fork") |
| Codeman's classic UI (section A) | served | not shipped in the end product; kept on a dev flag as a reference until the new UI covers what we need, then removed | removes ~3.6 MB of JS we do not maintain |

Recommendation: do it in two steps. **Step 1 (with P4 step 1):** the user-facing names (UI, docs,
package, bin, MCP, notices). **Step 2 (its own commit, after P4):** env vars, data dir, socket,
headers, cookie, with the `CODEMAN_*` fallback and a one-shot data move, tested on both PCs and the
tablet at once.

Questions:
6. Name: keep "AgentMeet"? (bin `agentmeet`)
7. Rename env vars, data dir and headers too (step 2), or keep those internal names?
8. Classic UI: dev flag then remove (rec.), or keep serving it?

### H. Product flow: Slack + Zoom (human, 2026-11-30). Supersedes B and E

**Flow**

```text
/  -> not logged in ............ /login
   -> no admin account yet ..... /setup/admin      (first run only: create the admin)
   -> setup not finished ....... /setup            (wizard)
   -> otherwise ................ /home             (pick or create a project)
/p/<project>                     Slack-style workspace of that project
/p/<project>/meet/<id>           Zoom-style meeting inside that project
```

1. **Auth.** Every page except `/login` and `/setup/admin` needs a login. First run (no account in the
   user store) shows "create admin" once, then never again. Reuse the scrypt user store of multi-user
   mode (`users.json`, 0600) as the one account source; `CODEMAN_PASSWORD`-only login goes away
   (env password stays only as a recovery path, decided at build).
2. **Setup wizard** (resumable, each step skippable, re-openable from Settings):
   detected CLIs + sign-in state (read only, the CLI logs itself in) · model endpoints (OpenRouter key,
   local llama) · this computer's role (hub / member + token) and member computers · first agents and
   the org chart (templates: manager, coder, analyst) · done.
3. **Home** = project list + "New project". A project = one case (folder, git) + its agents, channels,
   meetings, tasks. Existing cases show up as projects.
4. **Project workspace (Slack style).** Left: channels (`#general`, `#tasks` (task events), one per
   topic the user makes), DMs (one per agent), meetings (live / past). Middle: the channel's messages.
   Right: a panel for the thing clicked (agent profile, task, file preview, terminal).
   - Humans and agents post. An agent posts with a new MCP tool `post_message({channel, text, files?})`;
     a file (image, pdf, md, csv, ...) is an upload into the project folder `.agentmeet-files/`
     (same allowlist + magic checks as Codeman's prompt uploads) and renders inline.
   - `@agent` in a channel, or any message in its DM, is delivered to that agent as a turn in its
     live session (started if needed, same path as delegation); its answer comes back through
     `post_message`, never by reading the screen.
   - Task created / done / failed, rerouted, e-stop: system messages in `#tasks`.
5. **Meeting (Zoom style)**, started from a channel ("Start meeting" with agents + mode). Gallery of
   tiles (section D states), a meeting chat beside it, controls at the bottom (mode, pause, next,
   end, invite, private message, e-stop).
   - **Share screen** = an agent's live terminal on the big stage (read-only for everyone; the user
     can take control). An agent can ask to share (`meeting_share`), the user can also pick a tile.
   - While the user is in a meeting, an agent's `post_message` and files go to the **meeting chat**;
     otherwise to the channel. At the end the transcript, summary and decisions are posted to the
     channel that started it, and decisions can become tasks.

**Server additions** (all JSON/JSONL under the data dir, one serialized writer each, the same pattern
as tasks): projects (`projects.json`, wraps cases), channels + messages (`projects/<id>/channels/<ch>.jsonl`,
capped, paged), files (in the project folder), meetings (section D). One SSE event per kind
(`chat:message`, `agent:meeting`). Multi-user stays: a project has members (users); session ownership
rules apply.

**Tech (human: lightweight, few dependencies).** Preact + htm, vendored, no build step, no transitive
deps (about 13 KB together); xterm.js (already vendored) for terminals. No CSS framework. Plain-DOM is
the fallback if even that is too much.

**Paths.** The new UI owns `/` (the human's first visit is `/`). Codeman's UI moves to `/classic/`
behind a dev flag, then is removed (section G).

**Naming (human asked for a recommendation; quick web check 2026-11-30, not a trademark search).**
"AgentMeet" is taken: agentmeet.net bills itself "Google Meet, but for AI agents". "Roundtable" is an
open-source AI dev-squad repo. Candidates with no AI-agent product found:

| Name | Why | Bin / env / data dir |
|---|---|---|
| **Conclave** (rec.) | a closed meeting that decides; short, unused in this space | `conclave`, `CONCLAVE_*`, `~/.conclave` |
| Bullpen | the open room where a team works and huddles (Slack + meeting) | `bullpen`, `BULLPEN_*`, `~/.bullpen` (a VC firm uses "Bullpen Capital") |
| Quorum | the members needed to decide | taken by a JPMorgan blockchain |

Rename internals: **yes** (human). Step 2 of section G, with the old `CODEMAN_*` names read as a
fallback for one release and a one-shot data-dir move.

**Build order (each step testable)**

1. Rename step 1 (name, package, bin, MCP, notices) + vendor Preact/htm + the `/` shell:
   auth gate, first-run admin, login, router, SSE client. Classic UI to `/classic/`.
2. Setup wizard.
3. Home + projects store.
4. Channels + messages + files store, `post_message`, `@agent`/DM delivery; workspace UI.
5. Agent panel (terminal, tasks, memory, skills, org, host, usage) in the right panel.
6. Meeting store + coordinator + `meeting_say`/`meeting_share` (unit tested with fake sessions).
7. Meeting UI: gallery, stage (share screen), meeting chat, controls; live acceptance.
8. Rename step 2 (env, data dir, socket, headers, cookie) on both PCs + the tablet at once.
9. Android client on the same API (later, human).

**Acceptance (P4), replaces F**

1. Fresh data dir: `/` -> create admin -> wizard -> home -> new project, in one pass, no terminal.
2. In `#general`, `@coder fix X` reaches the coder's session; its reply and a screenshot it sends
   show in the channel.
3. A 4-agent standup meeting (claude, agy on computer B, opencode, codex/copilot) runs to its limit
   alone; summary posted to the channel; a decision becomes a task that obeys the org rules.
4. Share screen shows the real terminal; the user takes control and types.
5. During the meeting an agent's file lands in the meeting chat, not the channel.
6. Pause, private message and e-stop work mid-meeting.

### Open questions for the human (P4, round 2)

1. **Name**: Conclave (rec.), Bullpen, or your own?
2. **Agent replies in chat**: an agent answers only when `@`-mentioned or DMed (rec., saves quota), or
   reads every message in channels it is in?
3. **Meeting sessions**: each agent's own live session (rec., keeps its context), or a fresh one?
4. **Moderator** default: plain round robin (rec., no extra cost), or a chosen agent?
5. **Projects vs cases**: one project = one case folder (rec.), or a project can hold several folders?

### Open questions round 1 (answered 2026-11-30)

1. Tech: lightweight, few deps -> Preact + htm vendored (section H).
2. Path: the new UI owns `/`; classic to `/classic/` (section H).
3-4. Carried to round 2.
5. Classic features in v1: superseded by the Slack + Zoom flow (section H).
6-8 (section G). Name: recommendation asked (section H). Rename internals: yes. Classic UI: dev flag, then removed.

### I. Decisions round 2 (human, 2026-11-30)

1. **Name: Conclave.** bin `conclave`, env `CONCLAVE_*`, data dir `~/.conclave`, tmux socket `conclave`.
2. **Agents answer only when `@`-mentioned or DMed.**
   **Delegation is shown as chat, behind the scenes nothing changes.** When agent A delegates to B
   (`delegate_task`, the P3 algorithm: org rules, depth, quota router, e-stop, all as today), the
   UI posts a message *as A*: "@B <task title> + brief". B's start / result / failure appear as B's
   replies to it. These are **display messages generated from task events**: they are never delivered
   to any session, and an agent never reads them as input. (Safe: no new path for one agent to
   drive another.)
3. **Meetings use each agent's own live session.**
4. **Each project has a project lead (an agent).** The lead moderates the project's meetings by
   default (picks the next speaker, writes the rolling summary, proposes tasks from decisions).
5. **A project can have several folders.** The user adds folders; agents of the project can read them.

### J. What that means for the design

- **Project** = `{ id, name, lead, agents[], folders[{path, host, access}], channels[] }`. The first
  folder is the **main folder**: sessions start there, worktrees are made from it, git status reads it.
  Other folders are given to the CLI per launch through a registry capability (`addDirArgs`, e.g.
  claude `--add-dir <path>`), never by branching on the CLI id; a CLI without one gets the paths
  listed in its snapshot ("you may read these folders") only.
- **Delegation display**: a task-event listener (`agent:task` already exists) writes the display
  message into the project's channel. Map task -> project through the task's case / folder.
- **Lead as moderator**: the lead is one more participant with two extra tools (`meeting_next`,
  `meeting_end`); the coordinator still enforces every limit (rounds, chars, timeouts, e-stop), so a
  lead that loops is cut off the same way.

### Open questions for the human (P4, round 3)

1. **Where delegation shows**: in the channel where the request started (if any), else `#general`,
   as a **thread** (the "@B do X" message + B's replies inside it) (rec.), or flat in `#tasks`?
2. **Can you reply in that thread?** Rec.: yes, and your reply goes to B as a private instruction
   (into B's next turn), like a DM. Or read-only?
3. **Org chart**: one company-wide org (today) with a lead picked per project (rec.), or a separate
   org per project?
4. **Extra folders: read-only or read-write?** Most CLIs cannot enforce read-only (claude `--add-dir`
   grants edit too). Rec.: label them read-only in the prompt + a deny rule where the CLI supports
   one, and say honestly in the UI that it is a request, not a sandbox. Or simply read-write?
5. **Folders on other computers**: a folder belongs to one computer (this PC or a member). An agent
   on computer B can only see B's folders. OK? (rec.: yes, the UI shows the computer next to each folder.)
6. **@mention while the agent is busy**: queue it for its next turn (rec.), or interrupt?
7. **Other humans**: v1 single user (you) (rec.), or several people in a project's channels now
   (multi-user mode exists, but it is not a sandbox: every session runs as the same OS account)?
8. **Threads in general**: Slack-style threads everywhere (rec., keeps channels readable), or flat
   messages only in v1?

### K. Decisions round 3 (human, 2026-11-30)

1. Delegation shows as a **thread in `#tasks`**.
3. **Org chart per project**: a small team under the project lead. The human is the manager above
   every project lead (like a real company). Consequence: P3's one `agents/_org.json` becomes one org
   per project (`projects/<id>/org.json`); the delegation rules (direct reports + peers, depth 2,
   e-stop) apply inside a project; the human (`ORG_ROOT`) sits above all leads. An agent may belong
   to several projects (a role in each), its memory stays its own.
4. **Folder access per folder, chosen by the user**: read-only or editable. Honest limit stays: most
   CLIs cannot enforce read-only, so it is enforced where the CLI has a deny rule and asked in the
   prompt elsewhere; the UI says which.
5. **One project = one computer ("one site, no WFH")**: every agent and folder of a project lives on
   that project's computer (this PC or a member). The human visits from anywhere (web UI on the hub,
   meetings included) without going to the site. Consequence: a project carries `host`; its agents
   start there; no cross-computer delegation inside a project.
6. **@mention while busy**: queued for its next turn.
7. **Single user** (only the human) in v1.
2. **The human can reply in a delegation thread**: the reply goes to the agent doing the task as a
   private instruction for its next turn (queued, like a DM).
8. **Threads everywhere** (Slack style): a channel shows top-level messages, replies sit in threads.

### L. P4 build order (final, replaces the list in H)

1. Rename step 1 to **Conclave** (UI, docs, package, bin, MCP name, THIRD_PARTY_NOTICES) + vendor
   Preact/htm + the `/` shell: auth gate, first-run admin, login, router, SSE client. Classic to `/classic/`.
2. Setup wizard.
3. Projects store (`host`, lead, agents, folders with access, per-project org) + Home. P3's global
   org moves into projects (migration: today's org becomes one project).
4. Channels, threads, messages, files; `post_message`; `@agent`/DM/thread-reply delivery with a
   per-agent queue; delegation threads in `#tasks` from task events. Workspace UI.
5. Agent panel (terminal, tasks, memory, skills, org, usage) in the right panel.
6. Meeting store + coordinator (lead moderates) + `meeting_say` / `meeting_share` / `meeting_next` /
   `meeting_end`, unit tested with fake sessions.
7. Meeting UI: gallery, stage (share screen), meeting chat, controls. Live acceptance (H list).
8. Rename step 2 (`CONCLAVE_*` env with `CODEMAN_*` fallback, `~/.conclave` move, socket, headers,
   cookie) on both PCs at once.
9. Android client (later).

### M. Round 4 (human, 2026-11-30): workspace, global rail, two Android layouts

- **"Project" is now "workspace"** in the UI and the docs from here on (Slack's word). The store in L
  step 3 becomes the workspaces store; routes `/w/<workspace>` instead of `/p/<project>`.
- **Two sidebars like Slack desktop.** A global rail (workspace icons, then Activity, Agents, Skills,
  Learning, Usage, Tasks, Sessions, Computers, Settings, emergency stop) sits above every workspace; the
  workspace sidebar (channels, meetings, DMs to agents) sits beside it. Every existing feature gets a
  global screen: mockup boards 9-18.
- **Slack patterns to borrow, not its look** (screenshots in `code_reference/`, gitignored): picker
  with "Create a new workspace" on top and the list under "or open an existing workspace"; workspace
  name menu + settings + new message at the sidebar top, "Find a channel or agent" search, Threads /
  Files / Drafts / Saved shortcuts; channel header with member count, search, meeting button and
  Messages / Files / Pins / Meeting notes tabs; date dividers; reply avatars on a thread link;
  composer toolbar; "Also send to #channel" on a thread reply.
- **Android = two layouts of one app**, not two apps: same Kotlin code, layout chosen by window width
  class (Compose `WindowSizeClass`), so the APK stays one build.
  - **Phone** (compact width): bottom nav (Home, DMs, Activity, More), one pane at a time, thread
    and agent panel open as full screens, meeting as a 2-column tile grid with chat in a sheet.
  - **MatePad T10s** (10.1", 1920x1200, Android 10/API 29, no Google services, 2 GB RAM): landscape
    = rail + channel list + messages, thread as a right pane; meeting = 2x2 tiles + chat pane.
    Portrait = rail + messages, channel list in a drawer.
  - RAM budget stays under 150 MB on the tablet; terminals render only when visible.
  - Mockups for both after the web mockup is approved (Android is still after web, L step 9).

### N. Avatar pack and meeting backgrounds (human asked, 2026-11-30)

- **Avatars: DiceBear, self-hosted.** Engine is MIT; license is per style, so ship only CC0 styles
  (Notionists, Lorelei, Open Peeps, Pixel Art Neutral, ...). Re-check each style against the styles
  repo's LICENSE.md before vendoring; drop any CC BY one (Fun Emoji) or keep an attribution page.
- Generated on our server from the npm packages (pinned, `--ignore-scripts`), never the public HTTP
  API: an agent's name/id must not leave the machine. Seed = agent id, so the same agent always gets
  the same face; the user can pick style + reroll seed in the agent profile. Stored as SVG in
  `agents/<id>/avatar.svg` (a few KB, fine on the 2 GB tablet; Android renders the same SVG).
- **Backgrounds: 10 Unsplash office photos** (human pick, 2026-11-30), no people in them, Unsplash
  License (free, no attribution; we do not build a photo service, so the compile ban does not apply).
  1280x720 WebP q55, metadata stripped, 520 KB total in `src/web/public/backgrounds/` with sources in
  `CREDITS.md`. User may upload their own (same upload guards as prompt uploads). Tiles dim the photo.
- Done: `src/agents/avatar.ts` (`renderAvatar`, CC0 allowlist checked against the installed
  LICENSE.md by `test/agent-avatar.test.ts`), `@dicebear/core` + `@dicebear/styles` 11.0.0 exact.

### O. Open source, AGPL-3.0 (human, 2026-11-30)

- Conclave is open source, **AGPL-3.0-only** (`LICENSE`); paid add-ons later (open core): Android app in
  the stores, an end-to-end-encrypted relay instead of Tailscale, team features, support. Full SaaS was
  rejected: agents run the user's own CLI logins on the user's own computers, and a hosted version would
  either run those subscriptions on our servers or stream every terminal through ours.
- Codeman, Hermes and agent-standup are MIT; their notices live in `THIRD_PARTY_NOTICES.md` (plus DiceBear
  and the Unsplash backgrounds). Unchanged Codeman sub-packages keep MIT.
- Before the repo goes public: no secrets found in our 53 commits (2026-11-30 scan); the author email is in
  commit metadata and one doc names a member hostname, the human decides on both; `code_reference/` stays
  gitignored; finish the rename (L step 1 and 8); rewrite README and `.github/SECURITY.md` for Conclave.

### P. Setup wizard: admin only, once, ends with the admin's profile (human, 2026-11-30)

- Runs once, right after `/setup/admin`, and only for the admin. Other users never see it; they get
  their own short profile step on first sign-in. Done state is stored server-side (one flag), so a
  second browser does not reopen it. Re-openable later from Settings (admin only).
- Steps: coding agents found (read only) · models (OpenRouter key, local llama) · this computer's
  role (hub / member) and member computers · first agents + org chart · **your profile** · done.
- **Profile** (proposal): display name, avatar (same DiceBear picker as agents, or upload), language
  and timezone, and a few lines "about me / how agents should work with me". That text becomes the
  user's `USER.md` memory (Hermes design, section 2 of P2), so every agent starts knowing who it
  works for. Editable later in Settings → Account.

### Q. Step 3 build notes: workspaces store + Home (2026-11-30)

- Store: `workspaces.json` in the data dir (0600, one serialized writer; a file that does not parse is
  refused, never overwritten). A workspace = name, `host`, main folder (a case), extra folders marked
  read only / editable, lead, agents, and its own org.
- **Org migration without breakage**: a session whose case is a workspace's main folder follows that
  workspace's org (`orgForCase`); every other session keeps the global `_org.json`. Delegation, the
  snapshot, `self/team` and the org-memory check all use it. Worker limits stay global.
- Default org of a new workspace: the lead under the human, everyone else under the lead, and no
  explicit `canDelegateTo`, so agents added later can be handed work by the lead too.
- Deleting a workspace removes the record only: folders, files and agents stay.
- Not yet: a workspace on a member computer (the store takes `host`, the UI offers only this
  computer), passing extra folders to the CLI (`addDirArgs`, step 4/5), channels (step 4).

### R. Step 4 build notes (2026-11-30)

- **Logins without a password (multi-user default).** Agent panes get `CONCLAVE_AGENT_TOKEN_FILE` (0600, HMAC of the session id under an instance key); the server's own inject calls carry an in-memory token. Limit: one OS account, so this proves "a local Conclave pane", not a sandbox.
- **Store.** One JSONL per channel under `<data>/chat/<workspace>/`, 0600. `#general` and `#tasks` are required; DMs are `dm-<agent>`. Shortcut: a file keeps its newest 4000 lines past 5000.
- **Who hears a message.** DM → that agent; `@mentions` → those; thread reply → agents who spoke in it (and a live task's worker in `#tasks`); otherwise the lead. Agent posts are never delivered (no agent-to-agent loops; delegation has its own limits).
- **Sessions.** One chat session per agent per workspace, a queue, delivery when idle. Shortcut: the map is in memory, so a restart starts a fresh chat session.
- **Two workspaces cannot share a main folder** (a session finds its workspace by folder).
- **Not done yet:** file uploads in chat (4f), human-avatar from profile in messages, persisting chat sessions across restarts, real-agent delivery tested live (only fakes + the UI were run, to save quota).

### S. Steps 5-7 build notes and open TODO (2026-11-30)

- **Done:** 4f files in chat, 5 agent panel, 6 meeting store + coordinator (`meeting_say/next/end/share`), 7 meeting room UI.
  All tested with fakes, the shell test agent and the browser; no real CLI was started (quota).
- **TODO, step 7 live acceptance (human: after step 8):** one real standup with 3-4 agents (claude, opencode,
  antigravity, maybe copilot): turns arrive, Speaking moves, a timeout skips, the lead's `meeting_end` posts the
  summary to the channel, `meeting_share` puts a real terminal on the stage and typing in it reaches the agent.
- **TODO, not built:** an agent's `post_message` during a meeting goes to the meeting chat (still the channel);
  "make tasks from decisions" button; debate sides (today: the order the user lists); a message to everyone in a
  meeting is read with each agent's next turn, not pushed at once; meeting timers are in memory (restart = paused).

### T. Step 8 build notes: rename step 2 (2026-11-30)

- **Env:** `CONCLAVE_<X>` is copied onto `CODEMAN_<X>` at start (`src/config/env-compat.ts`, first import via
  `src/config/boot.ts`); the new name wins. Panes get both names. Readers still use `CODEMAN_*` inside.
- **Data dir + socket:** `~/.conclave[-x]` + `tmux -L conclave[-x]`. `conclave web` moves `~/.codeman[-x]` once,
  refused while tmux runs on the old socket or a detached server holds the old pidfile: then the old dir AND old
  socket stay in use together until those sessions are closed and the server restarts.
- **Cookie + headers:** `conclave_session` (old `codeman_session` still accepted, cleared on logout, stripped by
  the web-tab proxy). `X-Conclave-Parent-Session` / `-Agent-Origin` / `-Hook-Secret` are read as the old names;
  the CLI and MCP send both names for one release. Browsers just log in again once if needed.
- **Sensitive list** covers `.conclave*` and, new, `agent-key`, `agent-tokens/`, `member.json`, `hub-members.json`.
- **Not moved (upstream installer paths, unused here):** `install.sh`, `docker/`, `scripts/*.service`,
  `self-update.sh`, `run-beta.sh`, skill docs. Fix when Conclave gets its own installer.
- **Rollout:** pull on both PCs, close sessions, restart each server once (the move happens then). Hub instance
  `agentdev` becomes `~/.conclave-agentdev`.

### U. Step 7 live acceptance (2026-11-30)

- **Ran** a planning meeting, 1 round, on four backends: Coder (opencode, `opencode/deepseek-v4.1-flash-free`),
  Router (opencode via the OpenRouter endpoint, `openrouter/free`), Pilot (copilot, default model), Analyst
  (agy, lead + moderator). All four answered with `meeting_say` (10-75 s each), each building on earlier
  turns; Analyst closed with `meeting_end`; summary + decisions landed on the page and in #general.
- **Fixed on the way:** chat/meeting sessions use the agent's first `cliChain` entry when it names an endpoint
  (as task workers do); copilot gets the agent tools per launch (`--additional-mcp-config` +
  `--allow-tool=agentmeet`); Copilot's folder-trust dialog is auto-answered with the session-only "Yes";
  first-prompt delivery waits while a trust dialog is up (it ate the prompt before); agy's allow list is
  topped up at boot when a newer agent tool is missing (meeting tools stalled on approval dialogs).
- **First run also proved:** timeout skip (5 min) and the moderator closing prompt.
- **Not tested live:** `meeting_share` stage + typing into it; pause/resume with real agents.
- **TODO:** an agent whose provider errors ("Provider returned error") idles until the turn timeout; detect
  it and skip early. `endedReason` says "round limit" when the moderator closed it. "On stage" buttons still
  show on an ended meeting.

### V. Free mode (2026-11-30)

- **Human ask:** run the whole team at $0; pay only for the lead's subscription.
- **Shape:** a workspace switch (`freeMode`) plus `freeSources` (CLI or endpoint ids the human says cost nothing,
  e.g. Antigravity on a personal Google account). Under it every agent but the workspace lead may only use free
  entries of its own CLI chain: OpenRouter `:free` models or `openrouter/free`, an endpoint on loopback or the
  local model install, OpenCode `*-free` models, or a declared source. Any other endpoint may be a paid API, so it
  is never assumed free. Rule lives in `src/agents/free-mode.ts`.
- **Covers:** chat and meeting turns (session start picks the first free entry, or posts "no $0 option" in the
  thread), and delegated tasks whose case is that workspace's main folder (the router skips non-free entries,
  holds the task when none is left). The lead is never limited.
- **Shortcut:** a session already running keeps its CLI until it ends; switching free mode on does not restart it.

### W. Support agent: change Conclave from inside Conclave (human, 2026-11-30). APPROVED

**Goal:** a "Support" agent the user talks to in the web UI ("the meeting button is broken", "add a
mute toggle"); it changes Conclave's own code and the running server picks it up without the user
touching a terminal.

**Why this is risky:** it is an agent with write access to the program that holds every other
agent, its memory, the hub token and the user's logins. A bad edit can stop the server it needs to
fix itself, and a prompt-injected agent elsewhere could ask it for a backdoor. Codeman's self-updater
stays off (AGENTMEET rules), so this must not become a second, looser updater.

| Option | How a change goes live | Cons |
|---|---|---|
| A. Edit in place, restart | agent edits the checkout, build, restart | one bad edit takes the server down; no review |
| B. Branch + checks + one-click apply (recommended) | agent works in a git worktree on a `support/<n>` branch; Conclave runs typecheck, lint and the related tests; the user sees a summary + diff and clicks **Apply**; Conclave merges, builds and restarts; the previous commit is kept for **Undo** | one click per change |
| C. Same as B, auto-apply when checks pass | no click | the checks are the only gate on code that runs with all your keys |

**Recommendation:** B. A built-in agent (`support`, the user's chosen coding agent) with a
`#support` channel. It works only in a worktree of the Conclave checkout, never on the live tree.
Apply = fast-forward merge onto the running branch, `npm run build`, restart through the service
manager (needs `service install`, else Conclave relaunches itself detached like `web -d`). Before the
restart Conclave records the old commit; if the new server does not answer `/api/status` within 60 s
it rolls back and restarts the old build. Tmux sessions (every agent) survive the restart.
Admin only. Messages from other agents never reach the support agent (only the human's #support).
Frontend-only changes need no restart (cache-busting already reloads them); the summary says which.

**Open questions**
1. Option B (click Apply) or C (auto when checks pass)?
2. Which coding agent runs Support: the lead's subscription CLI, or its own choice in settings?
3. Should Support also be allowed to commit/push to your GitHub repo, or only to the local checkout?

**Decisions (human, 2026-11-30):** option B, a change goes live only after the user clicks Apply;
Support runs on the lead's coding agent (the subscription); commits stay local, never pushed.
Build is the next session's work (the user cleared this one).

**Build notes (2026-11-30):** `src/agents/support.ts` (tickets in `<data>/support/tickets.json`, worktrees
in `<data>/support/wt/<id>`), routes `src/web/routes/support-routes.ts`, restart + rollback helper
`scripts/support-restart.mjs`, page `/support` (top-bar link, admins only). Check = one squashed commit,
`tsc --noEmit`, eslint on changed TS, frontend syntax, `vitest related`. Apply = fast-forward merge
(rebase + re-check first when the live branch moved), `npm run build` when running from `dist/`, restart
unless only `src/web/public/` changed. Undo = `git revert`. Rollback verified by hand against a fake
server. Gaps: you talk to Support on its ticket (message box + a "Watch Support" terminal frame), not in a #support channel; there is no SSE event
(the page polls every 3 s); a member computer gets no Support (it runs on the hub only).
