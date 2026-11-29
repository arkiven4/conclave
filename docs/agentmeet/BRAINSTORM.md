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
