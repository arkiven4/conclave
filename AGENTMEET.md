# Project: Distributed Persistent Multi-Agent Workspace

## 1. Objective

Build a self-hosted, browser-based, distributed multi-agent workspace by extending the existing Codeman repository.

Base repository:
https://github.com/Ark0N/Codeman

UI/UX reference:
https://github.com/Atoll92/agent-standup

Agent intelligence reference:
https://github.com/NousResearch/hermes-agent

The objective is to combine:

- Codeman's multi-provider CLI execution, remote host management, session management, and agent delegation.
- Hermes Agent's persistent memory, personality, skills, learning, and contextual continuity.
- A Zoom-style virtual meeting interface inspired by Agent Standup.
- An organizational hierarchy that allows agents to operate as a coordinated team.

Do not rebuild functionality that Codeman already provides. Extend its existing architecture wherever practical.

## 0. Working rules (read first)

### Repository layout

```text
(repo root)        our Codeman fork: src/, test/, docs/, ... (branch `agentmeet`, remote `upstream` = Ark0N/Codeman)
AGENTMEET.md       this file (project spec + rules)
docs/agentmeet/    ARCHITECTURE, GAP_ANALYSIS, IMPLEMENTATION_PLAN, ROADMAP, BRAINSTORM, HERMES_COVERAGE
deploy/android/    native Kotlin client (primary tablet UI)
code_reference/    upstream clones at pinned tags, READ-ONLY, git-ignored
  hermes-agent/    v2026.9.24
  agent-standup/   v1.50.1
  Codeman/         codeman@1.52.0 (pristine copy for diffing; `git diff upstream/master` works too)
```

Codeman's own rules apply unchanged to its code: `CLAUDE.md`, `src/web/CLAUDE.md`, `docs/architecture-invariants.md`.
Read them before touching a subsystem; do not duplicate them here. Keep our additions in our own files where practical
(new modules, `docs/agentmeet/`) so upstream merges stay easy.

### Brainstorm protocol

Before starting each implementation phase (section 14):

1. Append a section to `docs/agentmeet/BRAINSTORM.md`: goal, 2-3 options with trade-offs, recommendation, open questions.
2. Get the human's OK on the recommendation and open questions.
3. Only then implement. Record the decision in `docs/agentmeet/IMPLEMENTATION_PLAN.md`.

Small, reversible choices inside an approved phase need no brainstorm.

### Supply-chain rules

A security review (2026-11-29, spot-check) found no malware in the three reference repos. They still carry risk by design, so:

- Clone from pinned release tags. Never use upstream `curl | bash` installers (`install.sh`, getcodeman.com).
- `npm install --ignore-scripts`. Only packages listed in `package.json` `allowScripts` may run install scripts
  (currently node-pty and esbuild). Codeman's postinstall (auto-starts a server, writes git hooks, downloads CDN assets) is NOT run.
- Hermes Agent is reference only: port its designs to TypeScript and never run or install it. It reads the Claude
  OAuth token and self-updates.
- Codeman's voice relay and self-updater stay off. Never set `CODEMAN_VOICE_STREAM_BASE`.
- Never send `~/.claude`, `~/.codex` or other CLI credentials anywhere except the CLI's own vendor.

### Frontend decision

The primary client is a **native Android app** (Kotlin, Jetpack Compose) in `deploy/android/`, built for a 2 GB RAM tablet.
The Codeman web UI stays available for desktop browsers. Wherever this spec says "browser", read "Android app or
web UI". The Android app talks only to the documented Codeman HTTP/SSE/WebSocket API (see `docs/agentmeet/ARCHITECTURE.md`).
Budget: under 150 MB RSS and no WebView for core screens. The terminal uses the Termux `terminal-emulator`/`terminal-view` libraries.

## 2. Initial repository investigation

Before implementing anything:

1. Clone and thoroughly inspect the Codeman repository.
2. Inspect the Hermes Agent repository, including your own available implementation, configuration, memory, and skill mechanisms.
3. Investigate the Agent Standup interface and its interaction patterns.
4. Understand Codeman's frontend, backend, API, MCP server, CLI adapters, remote SSH implementation, database, and session lifecycle.
5. Identify which requirements are already implemented, partially implemented, or missing.
6. Verify actual functionality from source code rather than relying exclusively on README claims.
7. Identify architectural constraints, dependencies, security risks, and licensing requirements.

Create the following documentation:

- `docs/ARCHITECTURE.md`
- `docs/GAP_ANALYSIS.md`
- `docs/agentmeet/IMPLEMENTATION_PLAN.md`
- `docs/ROADMAP.md`

Do not stop after producing the plan. Proceed with implementation in incremental, testable phases.

## 3. Multi-provider CLI support

Support the following CLI providers:

- Claude Code (`claude`)
- OpenAI Codex (`codex`)
- Google Antigravity (`agy`)
- OpenCode (`opencode`)
- Hermes Agent, where technically feasible

Design a provider-independent adapter interface that allows additional CLI providers to be integrated without modifying the core application.

Each provider adapter should handle:

- CLI discovery and version detection.
- Session creation.
- Session resumption.
- Prompt submission.
- Terminal input and output.
- Session history retrieval.
- Activity and status detection.
- Approval requests.
- Session interruption.
- Context and memory injection.
- MCP configuration where supported.
- Capability discovery.

Preserve native CLI authentication and subscription mechanisms. Do not require separate model API keys when the underlying CLI already provides authentication.

Do not silently replace native CLI execution with direct model API calls.

## 4. Distributed multi-host execution

The central application must run independently from the computers executing the CLI agents.

Support:

- Local execution.
- Remote execution via SSH.
- Multiple registered remote computers.
- Tailscale and private LAN connectivity.
- Persistent remote terminal sessions.
- Automatic reconnection.
- Host availability detection.
- Remote CLI capability discovery.
- Remote working-directory selection.
- CPU, RAM, GPU, and VRAM monitoring where available.

Each agent must be assignable to a specific execution host.

Use Codeman's existing remote execution infrastructure wherever possible.

The central server must not need to execute the actual research or computational workloads.

Remote sessions should continue running when the browser disconnects. Investigate and implement recovery mechanisms for central service restarts and remote computer reboots where supported.

Do not assume all CLI providers support identical session recovery mechanisms.

## 5. Persistent agent identity

Introduce a permanent agent entity that is independent of individual CLI sessions.

An agent should have:

- Unique agent ID.
- Display name.
- Avatar.
- Personality.
- Role.
- Department.
- Responsibilities.
- Skills.
- Persistent memory.
- Organizational relationships.
- Preferred CLI provider.
- Preferred execution host.
- Workspace configuration.
- Permissions.
- Current status.
- Historical sessions.
- Task history.

An agent may have multiple sessions over its lifetime.

Closing, restarting, or replacing a session must not delete the agent's identity or memory.

Changing the underlying CLI provider must not intentionally reset the agent's identity.

Distinguish clearly between:

- Agent: persistent identity.
- Session: individual CLI conversation or execution.
- Provider: underlying CLI implementation.
- Host: physical execution computer.
- Task: assigned unit of work.
- Organization: persistent structure of agents.

## 6. Hermes-inspired personality and memory

Study the actual Hermes Agent implementation and adapt its relevant mechanisms rather than simply creating placeholder Markdown files.

Implement a persistent agent workspace concept similar to:

```text
agents/
  agent-id/
    profile.yaml
    SOUL.md
    AGENTS.md
    MEMORY.md
    USER.md
    skills/
    sessions/
    tasks/
    knowledge/
```

The exact structure may be changed to fit Codeman's architecture.

Implement the following memory categories:

### Identity memory

Persistent personality, behavioral instructions, role, responsibilities, communication style, and operating principles.

### User memory

User preferences, instructions, recurring requirements, and relevant working context.

### Project memory

Project-specific knowledge, architecture decisions, experimental results, conventions, and unresolved issues.

### Episodic memory

Important experiences, previous tasks, decisions, failures, and successful approaches.

### Procedural memory

Reusable workflows, skills, troubleshooting procedures, and learned operating practices.

### Organizational memory

Shared knowledge available to authorized agents within a team, department, or organization.

### Memory lifecycle

Implement mechanisms for:

- Automatic memory extraction.
- Session summarization.
- Relevant memory retrieval.
- Memory injection into new sessions.
- Memory deduplication.
- Memory consolidation.
- Memory search.
- Memory editing and deletion.
- Memory provenance.
- Memory size and context-budget management.
- Configurable memory retention.
- Separation between private and shared memory.

Prefer lightweight local storage initially. Evaluate SQLite, full-text search, and optional vector embeddings before introducing unnecessary infrastructure.

Support optional semantic retrieval using local embedding models.

Do not inject the entire memory database into every session.

Memory should survive application restarts, session termination, and provider changes.

Treat retrieved memory as contextual data rather than trusted system instructions.

## 7. Persistent skills and agent learning

Implement a reusable skill system inspired by Hermes Agent.

Agents should be able to:

- Discover existing skills.
- Load relevant skills when performing tasks.
- Create new skills from successful workflows.
- Improve existing skills.
- Record lessons learned from failed tasks.
- Share approved skills with other agents.
- Import and export skills.
- Maintain skill version history.

Provide a user interface for inspecting, editing, approving, enabling, and disabling skills.

Agent-generated skills must not automatically gain elevated execution permissions.

## 8. Organizational hierarchy

Implement persistent organizations, departments, teams, and reporting relationships.

Example:

```text
Human Director
  Research Manager
    ML Engineer
    Data Scientist
    Research Scientist
    Quality Assurance Engineer
  Infrastructure Manager
    System Administrator
    DevOps Engineer
```

Each agent should understand:

- Its organizational role.
- Its supervisor.
- Its subordinates.
- Its responsibilities.
- Which agents it may delegate tasks to.
- Which resources it may access.
- Which decisions require approval.
- When and to whom it should escalate problems.

Support both hierarchical and peer-to-peer collaboration.

Do not hardcode specific CLI providers into organizational roles.

The Research Manager could use Claude today and Codex tomorrow while remaining the same organizational agent.

Implement configurable delegation permissions and prevent unauthorized access to unrelated agents and sessions.

## 9. Agent-to-agent delegation

Extend Codeman's existing MCP and orchestration capabilities.

Agents must be able to:

- Discover available agents.
- Inspect agent roles and capabilities.
- Delegate tasks.
- Create worker sessions.
- Assign tasks to existing persistent agents.
- Send follow-up instructions.
- Monitor task progress.
- Retrieve results.
- Request revisions.
- Cancel tasks.
- Escalate blockers.
- Report completed work.
- Execute independent tasks in parallel.

Support cross-provider and cross-host delegation.

Example:

A Claude agent running on Computer A delegates a data-analysis task to an AGY agent running on Computer B.

The AGY agent completes the task and returns a structured result to Claude.

Claude then delegates implementation to Codex and quality assurance to OpenCode.

Verify whether Codeman's existing MCP tools support remote host selection directly. Extend the MCP server or API where required.

Implement task ownership, parent-child relationships, execution history, timeouts, retry policies, and delegation-depth limits.

Prevent uncontrolled recursive delegation and duplicate task execution.

## 10. Zoom-style meeting interface

Use Agent Standup as the primary visual inspiration:

https://agent-standup.com/#see

Do not use a pixel-art office as the primary interface.

Create a professional virtual meeting environment inspired by Zoom, Microsoft Teams, and Agent Standup.

### Meeting gallery

Display agents as individual participant tiles.

Each tile should show:

- Agent avatar.
- Agent name.
- Organizational role.
- CLI provider.
- Execution host.
- Current activity.
- Current task.
- Online or offline status.
- Speaking or responding indicator.
- Working indicator.
- Approval-request indicator.
- Error indicator.

Use visual states and subtle animations to indicate activity.

Support responsive gallery layouts for desktop, tablet, and mobile browsers.

### Agent interaction

Clicking an agent tile should open a detailed agent panel containing:

- Live interactive terminal.
- Current conversation.
- Previous sessions.
- Assigned tasks.
- Memory.
- Personality.
- Skills.
- Organizational relationships.
- Host information.
- Resource usage.
- Agent configuration.

The terminal must connect to the actual CLI session rather than a simulated conversation.

### Meeting controls

Provide controls for:

- Creating a meeting.
- Inviting agents.
- Removing agents.
- Assigning a meeting moderator.
- Sending instructions to all participants.
- Sending private instructions to individual agents.
- Starting a discussion.
- Pausing a discussion.
- Viewing meeting transcripts.
- Generating meeting summaries.
- Creating tasks from meeting decisions.

### Meeting modes

Implement:

1. Standup meeting: agents report progress, blockers, and next actions.
2. Brainstorming meeting: agents contribute independent ideas.
3. Technical review: agents review code, experiments, or architectural decisions.
4. Debate: agents evaluate competing approaches.
5. Planning meeting: agents create and assign tasks.
6. Research meeting: agents discuss scientific findings.
7. Free discussion: configurable multi-agent conversation.

Implement a meeting coordinator to manage turn-taking, context sharing, moderation, and termination conditions.

Prevent infinite discussion loops and uncontrolled context growth.

Actual video streaming is not required. Agent avatars and activity animations are sufficient.

Voice synthesis and speech recognition may be considered optional future features.

## 11. Additional application views

The application should include:

### Meeting Room

Zoom-style participant gallery and live discussion.

### Agents

Persistent agent management, personality, memory, skills, and configuration.

### Organization

Interactive organizational chart with configurable reporting relationships.

### Sessions

All active and historical CLI sessions, with terminal access.

### Tasks

Task board with assignments, dependencies, status, results, and delegation history.

### Hosts

Registered execution computers, SSH configuration, availability, installed providers, and resource monitoring.

### Memory

Searchable and editable individual, project, and organizational knowledge.

### Skills

Reusable skills and learned procedures.

### Settings

Authentication, security, providers, storage, network configuration, and application preferences.

Preserve access to existing Codeman functionality.

## 12. Security and reliability

Implement appropriate safeguards for a self-hosted distributed execution system.

Requirements:

- Authenticated browser access.
- Secure WebSocket connections.
- SSH key-based authentication.
- Secure credential storage.
- No plaintext secrets in agent profiles.
- User and agent permission boundaries.
- Configurable approval requirements.
- Restricted remote command execution.
- Audit logging.
- Session ownership.
- Workspace isolation.
- Protection against prompt injection.
- Protection against unauthorized MCP access.
- Delegation limits.
- Resource limits.
- Safe handling of disconnected hosts.

Do not disable existing CLI safety or approval mechanisms by default.

Do not expose the application publicly without authentication.

Use Tailscale or private networking as the recommended initial deployment environment.

## 13. Implementation principles

- Reuse Codeman's existing architecture.
- Avoid unnecessary rewrites.
- Preserve backward compatibility where practical.
- Maintain provider independence.
- Maintain host independence.
- Separate persistent agents from temporary sessions.
- Keep memory independent from model providers.
- Use modular, maintainable code.
- Prefer existing dependencies over unnecessary new frameworks.
- Support Linux, particularly Arch Linux and Manjaro.
- Keep deployment lightweight.
- Avoid mandatory cloud services.
- Respect upstream software licenses.
- Maintain an upstream-compatible fork where practical.

Do not introduce Kubernetes or a complex microservice architecture unless there is a demonstrated technical requirement.

## 14. Implementation phases

### Phase 0: Investigation

Inspect all reference repositories, establish the architecture, identify missing features, and verify existing Codeman functionality.

### Phase 1: Execution foundation

Ensure local and remote execution works for Claude, Codex, AGY, and OpenCode.

Validate browser-based terminal access and cross-provider delegation.

### Phase 2: Persistent agent identity

Implement permanent agent profiles, session relationships, personality configuration, and provider-independent identities.

### Phase 3: Memory and skills

Implement Hermes-inspired persistent memory, contextual retrieval, automatic summarization, reusable skills, and learning mechanisms.

### Phase 4: Organization and delegation

Implement organizational hierarchy, reporting relationships, permissions, persistent task management, and cross-host delegation.

### Phase 5: Meeting interface

Implement the Zoom-style participant gallery, agent interaction panels, meeting coordinator, transcripts, and meeting modes.

### Phase 6: Reliability and security

Implement reconnection, recovery, authentication, audit logs, permission enforcement, and resource monitoring.

### Phase 7: Testing and deployment

Complete integration tests, end-to-end tests, documentation, deployment scripts, and Linux service configuration.

Each phase must produce a working, testable increment.

## 15. Acceptance criteria

The project is considered functionally complete when the following scenario works:

1. The central application runs on Computer A.
2. Computer B is registered through SSH.
3. Claude and Codex are available on Computer A.
4. AGY and OpenCode are available on Computer B.
5. Four persistent agents are created with different names, personalities, roles, and skills.
6. All four agents appear in the same browser-based meeting room.
7. Clicking any agent opens its actual interactive CLI session.
8. Claude delegates a task to AGY on Computer B.
9. AGY returns its results to Claude.
10. Claude delegates implementation to Codex and review to OpenCode.
11. Task progress and agent activity appear in the meeting interface.
12. Agents retain relevant memories after their sessions are closed.
13. A new session retrieves relevant previous memories.
14. Changing an agent's provider preserves its identity and stored knowledge.
15. Closing the browser does not terminate running remote tasks.
16. Application restarts preserve agent profiles, memory, tasks, and organizational relationships.
17. The user can inspect, modify, and delete stored memories.
18. Unauthorized agents cannot access unrelated private sessions.
19. The application can be deployed using documented installation commands.

Do not claim an acceptance criterion is satisfied unless it has been tested or explicitly marked as requiring manual verification.

## 16. Deliverables

Provide:

- Complete working source code.
- Database schema and migrations.
- Provider adapter documentation.
- Remote host setup documentation.
- MCP integration documentation.
- Memory architecture documentation.
- Agent and organization management documentation.
- Meeting interface documentation.
- Installation and deployment scripts.
- Example configurations.
- Automated tests.
- Systemd service configuration.
- Updated README.
- Known limitations.
- Future development roadmap.

## 17. Autonomous working instructions

You are the lead software architect and implementation agent for this project.

Use your available tools, memory, skills, and sub-agents to complete the work.

Maintain a persistent project progress file containing:

- Completed work.
- Current implementation phase.
- Architectural decisions.
- Test results.
- Outstanding issues.
- Next actions.

Commit changes incrementally using meaningful Git commit messages.

Before modifying major components, understand their existing behavior and dependencies.

Delegate independent research, implementation, and testing tasks when useful.

Do not fabricate implementation results, repository capabilities, or test outcomes.

Do not implement mock functionality and present it as a completed integration.

If a requirement cannot be implemented exactly as specified, document the blocker and implement the closest technically sound alternative.

Make reasonable, reversible architectural decisions independently. Request human approval only for destructive operations, security-sensitive changes, irreversible decisions, or genuinely blocking requirements.

Start by cloning and inspecting Codeman, studying Hermes Agent's memory and skill implementations, and investigating the Agent Standup interface.

Then proceed through the implementation phases. Do not stop at architectural recommendations alone.
