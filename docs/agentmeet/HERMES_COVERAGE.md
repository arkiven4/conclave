# Hermes Agent coverage map (v2026.9.24)

Every module group in `agent/` (125), `tools/` (90), `hermes_cli/` (152), plus `plugins/`, `gateway/`, `cron/`,
`skills/`, `acp_adapter/`, `apps/`, read from module docstrings on 2026-11-29. Each one has exactly one verdict.
Inventory command: see `docs/agentmeet/BRAINSTORM.md` (P2 audit 3).

Legend: **P2..P5** = ported in that phase · **HAVE** = Codeman or the CLI already does it · **SKIP** = deliberately not taken.

## Ported

| Hermes source | Feature | Phase |
|---|---|---|
| `tools/memory_tool`, `agent/memory*` | MEMORY.md / USER.md, caps, `§` entries, frozen snapshot | P2 |
| `hermes_cli/default_soul`, `personality` | SOUL.md personality per agent | P2 |
| `hermes_cli/profiles`, `profile*` | profiles = our agents | P2 |
| `hermes_cli/projects*`, `tools/project_tools` | project memory (PROJECT.md per case) | P2 |
| `agent/prompt*`, `agent/system*` | snapshot / prompt assembly, skill index | P2 |
| `tools/skills*`, `tools/skill*`, `agent/skill*` | skills, staged loading, create/patch, audit ledger + rollback, usage counts | P2 |
| `tools/write_approval`, `hermes_cli/write*` | per-agent write gate for memory and skills | P2 |
| `agent/background_review` | learning review (fork / Stop-hook / typed nudge) | P2 |
| `agent/curator*`, `hermes_cli/curator` | curator | P2 |
| `agent/learn_prompt` | `/learn` | P2 |
| `tools/session_search_tool` | FTS5 session search + episodic summaries | P2 |
| `agent/insights`, `agent/usage*` | insights (tokens, cost, skill use) | P2 |
| `hermes_cli/journey` | "what the agent learned" timeline = our learned-feed | P2 |
| `agent/learning*` | learning graph (API P2, view P4) | P2 / P4 |
| `tools/threat_patterns`, `tools/skills_guard`, `plugins/security-guidance` | injection / promptware scan on memory, skills, imports | P2 |
| `agent/redact` | secret redaction before storing | P2 |
| `agent/verification*`, `agent/verify_hooks`, `agent/coding_context` | verification guard ("are we coding?" + evidence) | P2 |
| `hermes_cli/verify` | project verify recipe: stored as a `verify:` line in PROJECT.md, used by the guard | P2 (new) |
| `hermes_cli/goals`, `goal_command` | goals = Codeman Ralph Loop + deadline | P2 |
| `agent/estop` | emergency stop (basic P2, delegation P3) | P2 / P3 |
| `agent/iteration_budget`, `agent/deadline` | goal budgets (P2), delegation budgets (P3) | P2 / P3 |
| `plugins/memory/*`, `providers/` | memory provider interface (built-in FTS only) | P2 |
| `hermes_cli/agent*` (import-agent), `hermes_cli/foreign*` | seed a new agent from an existing CLAUDE.md / AGENTS.md / Claude auto-memory (read only) | P2 (new) |
| `hermes_cli/backup` | agents store included in backup/export | P2 (new) |
| `skills/` bundled (MIT) | optional starter skills: hand-picked, reviewed, imported as drafts | P2 (new, optional) |
| `tools/delegate*`, `tools/async_delegation`, `agent/delegation*`, `agent/subagent*` | delegation, background tasks, child limits | P3 |
| `tools/delegation_transcripts` | tail-able worker transcripts = Codeman terminal per worker | P3 |
| `tools/subagent_worktree` | delegated worker runs in its own git worktree (Codeman worktrees) | P3 (new) |
| `tools/kanban*`, `hermes_cli/kanban*`, `agent/kanban*` | kanban board + worker turn-end guard | P3 |
| `cron/quota_hold` | hold/redirect work when quota is low = quota-aware routing | P3 |
| `gateway/.../room_*` (RoomLink, A2A forward) | cross-host agent membership; ours goes over SSH + MCP | P3 |
| `agent/moa*`, `hermes_cli/moa*` | Mixture-of-Agents meeting mode | P4 |
| `hermes_cli/approvals*` (suggest) | mine approval history into allowlist proposals | P5 (new) |
| `tools/approval*` | dangerous-command approval policy (Codeman Approvals Inbox + P5 permissions) | P5 |

## HAVE (Codeman or the CLI already does it)

| Hermes | Who does it |
|---|---|
| `agent/compaction`, `compression`, `conversation*`, `context*`, `micro`, `native`, `hermes_cli/partial*` | CLI compaction + Codeman auto-compact |
| `agent/plan_prompt` (`/plan`), `hermes_cli/init` (`/init`), `agent/side_question` (`/btw`) | Claude Code / Codex built-ins |
| `hermes_cli/loops`, `heartbeat`, `cron/*`, `tools/cronjob*`, `tools/blueprints` | Claude `/loop`, Codeman Cron |
| `tools/checkpoint*`, `hermes_cli/checkpoints` | Claude `/rewind`, git |
| `hermes_cli/worktree*`, `tools/working_tree` (`/diff`) | Codeman worktrees + Git panel |
| `agent/title` | Codeman auto-named sessions |
| `agent/subdirectory_hints` | CLIs load nested CLAUDE.md / AGENTS.md |
| `tools/todo`, `tools/clarify`, `tools/file*`, `tools/patch*`, `tools/fuzzy*`, `tools/terminal*`, `tools/process*`, `tools/code*`, `tools/read*` | CLI's own tools |
| `tools/mcp*`, `hermes_cli/mcp*` | CLI MCP support + Codeman MCP sync |
| `tools/web*`, `browser*`, `vision*`, `image*`, `video*`, `tts*`, `transcription*`, `voice*`, `x_search`, `homeassistant`, `discord_tool`, `feishu*`, `microsoft*` | CLI tools or an MCP server if wanted |
| `gateway/platforms/*`, `hermes_cli/gateway*`, `send*`, `telegram*`, `slack*`, `pairing`, `agent/outbound*` | Codeman Discord bridge + webhooks (Telegram later if wanted) |
| `hermes_cli/sessions*`, `session*`, `active*`, `terminal*` (breadcrumbs), `agent/session*`, `agent/activity` | Codeman session list, unified history, status |
| `hermes_cli/service*`, `doctor*`, `logs`, `status*`, `debug*`, `dump` | Codeman service install, `codeman doctor`, journald |
| `hermes_cli/web*`, `dashboard*`, `pty*`, `win*`, `apps/*`, `acp_adapter/*`, `hermes_cli/cli*`, `curses*`, `skin*`, `focus*`, `tips`, `banner`, `agent/display` | Codeman web UI + our Android app |
| `agent/anthropic*`, `codex*`, `gemini*`, `bedrock`, `azure`, `vertex`, `moonshot`, `lmstudio`, `copilot*`, `opencode*`, `models*`, `model*`, `provider*`, `fallback*`, `reasoning*`, `rate*`, `credits*`, `billing*`, `nous*`, `portal*`, `error*`, `retry*`, `empty*`, `turn*`, `chat*`, `stream*`, `think*`, `thinking*`, `repetition*`, `replay*`, `transcript*`, `served*`, `sdk*`, `jiter*`, `tool*`, `inline*`, `message*`, `markdown*`, `i18n` | Hermes's own model loop; each CLI has its own |
| `hermes_cli/auth*`, `credential*`, `copilot_auth`, `dingtalk*` | CLIs keep their own logins |
| `agent/shell_hooks`, `hermes_cli/hooks*`, `lifecycle*`, `middleware*` | Codeman hooks |
| `tools/url_safety`, `website*` | Codeman web-tab egress guard |
| `tools/env*`, `agent/runtime*`, `relay*` | Codeman envOverrides, workingDir |
| `hermes_cli/profile*` (clone) | copy an agent folder; no feature needed |
| `hermes_cli/suggestions` | Codeman Read My Mind |
| `hermes_cli/webhook` | Codeman webhooks |
| `hermes_cli/blueprint` | Codeman Cron + skills |
| `hermes_cli/archive` | used by our skill import/export (P2), no separate feature |

## SKIP (deliberately not taken)

| Hermes | Why |
|---|---|
| `hermes_cli/plugins*`, `plugin*`, `tools/plugin*`, `osv*`, `skillevaluator*`, `tirith*`, `lazy*`, `dep*`, `npm*`, `optional-mcps/`, `optional-skills/` hub installs | installs unreviewed code (AGENTMEET.md supply-chain rule) |
| `hermes_cli/update*`, `gitlock`, `stale*`, `relaunch`, `uninstall`, `gui*`, `linux*`, `macos*`, `container*` | Hermes's own installer/updater |
| `agent/vault*`, `hermes_cli/vault`, `secrets*`, `onepassword`, `agent/secret_scope`, `credential_pool` | we never handle CLI credentials |
| `agent/trajectory`, `agent/trace` (HF upload) | training-data export; ask if research needs it |
| `hermes_cli/pets`, `plugins/hermes-achievements`, `agent/reactions` (hearts), `tools/react` | cosmetic |
| `plugins/observability/langfuse` | sends traces to a third party; insights cover it |
| `plugins/teams_pipeline`, `plugins/google_meet`, `spotify`, `image_gen`, `video_gen` | unrelated integrations |
| `hermes_cli/anon*`, `free*`, `nous*`, `portal`, `managed*`, `install*` identity, `diagnostics` (S3 upload) | Nous Portal / Hermes-cloud specific |
| `agent/skill_bundles`, `hermes_cli/bundles` | several skills under one command; the skill index already covers it |
| `hermes_cli/security` (advisories), `claw`, `migrate` | Hermes's own advisories and migrations |
| `agent/api*`, `command*` (key_cmd), `errors`, `manual*`, `tools/path*`, `hermes_cli/build`, `callbacks`, `commands`, `config*`, `console`, `inventory`, `main*`, `platform`, `route`, `setup*`, `shared`, `sqlite*`, `timeouts`, `toolset*`, `urllib`, `vercel` | internal plumbing |
| `plugins/context_engine`, `hermes_cli/oneshot`, `stream_json`, `quiet`, `bang`, `clipboard`, `input*`, `pt*`, `stdio`, `stderr`, `timefmt`, `sizefmt`, `colors`, `completion`, `resource*`, `mem*`, `psutil*`, `process*`, `backend*`, `windows*`, `agent/battery`, `async*`, `thread*`, `periodic*`, `proxy*`, `ssl*`, `bounded*`, `client*`, `interrupt*`, `notification*`, `onboarding`, `status`, `history*`, `fast*`, `aux*`, `auxiliary*`, `oneshot*`, `account*`, `subscription*`, `surface*`, `agent/lazy*`, `legacy*`, `tools/ansi`, `audio*`, `binary*`, `budget*`, `daemon*`, `debug*`, `hook*`, `interpreter*`, `managed*`, `registry`, `schema*`, `self*`, `shell*`, `slash*`, `spill*`, `tip*`, `tour*`, `annotate`, `apply*`, `close*`, `desktop*`, `drive*`, `focus*`, `open*`, `preview*`, `arg*`, `bot*`, `fal*`, `neutts*`, `openrouter*`, `wake*`, `xai*`, `yuanbao*`, `computer*` | internal plumbing of Hermes's runtime or desktop GUI; nothing user-facing to port |
