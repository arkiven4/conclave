<h1 align="center">Conclave</h1>

<p align="center"><strong>Your AI coding agents, working as a team.</strong></p>

<p align="center">
  Chat with them in channels, hold meetings, hand off tasks, and let them remember what they learned.<br>
  Self-hosted. Uses the coding agents you already have: Claude Code, Codex, OpenCode, GitHub Copilot, Antigravity and more.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-1e3a5f?style=flat-square" alt="License: AGPL-3.0"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22%2B-22c55e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22+"></a>
  <img src="https://img.shields.io/badge/Linux%20%7C%20macOS-supported-3b82f6?style=flat-square" alt="Linux and macOS">
  <img src="https://img.shields.io/badge/status-early-eab308?style=flat-square" alt="Status: early">
</p>

<p align="center">
  <img src="docs/images/conclave/chat.png" alt="A Conclave workspace: channels and agents on the left, the team's chat in the middle" width="900">
</p>

---

## Contents

- [What is Conclave?](#what-is-conclave)
- [Quick start](#quick-start)
- [Install, step by step](#install-step-by-step)
- [First run](#first-run)
- [How it works](#how-it-works)
- [Run your team for $0 (free mode)](#run-your-team-for-0-free-mode)
- [Supported coding agents](#supported-coding-agents)
- [Use it from another computer, tablet or phone](#use-it-from-another-computer-tablet-or-phone)
- [Everyday commands](#everyday-commands)
- [Configuration](#configuration)
- [Terminal view](#terminal-view)
- [Security and privacy](#security-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Status and roadmap](#status-and-roadmap)
- [Credits and license](#credits-and-license)

---

## What is Conclave?

Coding agents like Claude Code or Codex are great alone. Conclave lets several of them work **together**, the
way a small team does:

- **Agents with a name, a role and a memory.** "Coder", "Reviewer", "Researcher"... Each one keeps its own notes
  about your project and about you, and writes down what it learned, so the next session starts where the last
  one ended.
- **A workspace like a team chat.** Channels (`#general`, `#tasks`, `#design`), direct messages, files.
  `@mention` an agent to ask it something; a message without a mention goes to the workspace lead.
- **Meetings.** Put several agents in a room with a topic: standup, brainstorm, review, planning, debate. They
  speak in turn, build on each other, and the meeting ends with a summary and decisions posted to the chat.
- **Delegation.** Agents hand work to each other along an org chart you set up. The task, its result and its
  evidence show up in `#tasks`.
- **Any mix of coding agents.** Each agent runs on the coding agent you choose: Claude Code, Codex, OpenCode,
  Copilot, Antigravity, Gemini and more. One agent can have a list of them, so its work moves to the next one
  when the first runs out of quota.
- **Free mode.** Pay for one subscription (your lead agent) and run everyone else on free models.
  [See below](#run-your-team-for-0-free-mode).
- **Several computers.** One computer is the hub; others join it and run agents locally (your GPU box, your
  laptop), all in the same workspace.
- **Self-hosted.** Runs on your own machine. Your code and your agents' memory stay there. Each coding agent
  signs in by itself; Conclave never stores or forwards those logins.

<p align="center">
  <img src="docs/images/conclave/meeting.png" alt="A finished planning meeting: four agent tiles, the summary, the decisions and the meeting chat" width="900">
  <br><sub>A planning meeting with four agents on four different coding agents (OpenCode, OpenRouter through OpenCode, GitHub Copilot, Antigravity).</sub>
</p>

---

## Quick start

On Linux or macOS with Node.js 22+, tmux and git installed:

```bash
git clone https://github.com/arkiven4/conclave.git
cd conclave
npm ci --ignore-scripts      # install dependencies without running their install scripts
npm rebuild node-pty         # build the one native part (the terminal)
npm run build
node dist/index.js web       # then open http://127.0.0.1:3000
```

The terminal prints a **setup code**. Open the page, enter the code, create your admin account, and a short
wizard sets up your first agents. That's it.

You also need at least one coding agent installed and signed in, for example
[Claude Code](https://docs.anthropic.com/en/docs/claude-code) or [OpenCode](https://opencode.ai). The wizard
shows which ones it found.

---

## Install, step by step

### 1. Requirements

| | Linux | macOS |
|---|---|---|
| Node.js 22 or newer | your package manager, [nodejs.org](https://nodejs.org) or [fnm](https://github.com/Schniz/fnm) | `brew install node` or [nodejs.org](https://nodejs.org) |
| tmux | `sudo apt install tmux` / `sudo pacman -S tmux` / `sudo dnf install tmux` | `brew install tmux` |
| git | usually already there | `xcode-select --install` |
| A C/C++ toolchain (to build the terminal module) | `sudo apt install build-essential python3` (Debian/Ubuntu) | Xcode command line tools (`xcode-select --install`) |
| At least one coding agent | see [Supported coding agents](#supported-coding-agents) | same |

Windows is not supported directly (Conclave needs tmux). It may work inside WSL2, but that is not tested yet.

Check what you have:

```bash
node --version   # v22.x or newer
tmux -V
git --version
```

### 2. Get the code

```bash
git clone https://github.com/arkiven4/conclave.git
cd conclave
```

### 3. Install dependencies

```bash
npm ci --ignore-scripts
npm rebuild node-pty
```

Why two commands? `--ignore-scripts` stops every package from running code on your machine during the install.
Only `node-pty` (the module that opens terminals) really needs a build step, so you run that one by hand. If it
fails, see [Troubleshooting](#troubleshooting).

### 4. Build

```bash
npm run build
```

### 5. Start

```bash
node dist/index.js web
```

Open **http://127.0.0.1:3000** in your browser. To use another port: `node dist/index.js web --port 3100`.

To keep it running after you close the terminal, start it with `-d` (see [Everyday commands](#everyday-commands)).

### 6. Start automatically at boot (recommended)

Install it as a service, so it starts by itself after every reboot and always uses the same port:

```bash
node dist/index.js service install --port 3000   # Linux: systemd user service; macOS: LaunchAgent
node dist/index.js service status                # installed? running?
```

On Linux this also turns on "lingering", so Conclave starts at boot even before you log in. Logs:
`journalctl --user -u conclave-web -f`. To remove it: `node dist/index.js service uninstall`.

After you pull a new version, rebuild and restart the service:

```bash
git pull
npm ci --ignore-scripts && npm rebuild node-pty
npm run build
systemctl --user restart conclave-web            # macOS: launchctl kickstart -k gui/$(id -u)/com.conclave.web
```

---

## First run

1. **Setup code.** The first start prints a line like
   `Conclave first run: open /setup/admin and enter this setup code: XXXXX-XXXXX`.
   It proves you are the person who started the server.
2. **Admin account.** Enter the code, pick a username and password. You can add more people later.
3. **The wizard** (all steps can be changed later):

   | Step | What it does |
   |---|---|
   | **This computer** | *Main computer (hub)* for your first or only Conclave computer. *Extra computer (joins a hub)* for one more machine that works for a hub you already have: paste the hub's address and a member token, and the wizard skips the steps below that only a hub needs. |
   | **Coding agents** | Lists the coding agents found on this computer, and the install command for the others. Installing is up to you. |
   | **Models** (optional) | Adds free extras: an [OpenRouter](https://openrouter.ai) key for its free models, or the address of a model server on your own machine (llama.cpp, llama-swap, Ollama, any OpenAI-compatible server). |
   | **Computers** (optional) | Creates member tokens so other computers can join this hub (see [Several computers](#several-computers)). |
   | **First agents** | Creates your first team: names, roles, and the coding agent each one uses. |
   | **Your profile** | A few lines about you, so your agents know how you like to work. |

<p align="center">
  <img src="docs/images/conclave/setup-agents.png" alt="Wizard step 1: the coding agents found on this computer" width="760">
</p>

4. **Create a workspace.** On the home page: **New workspace**, pick a folder (your project) and the agents.
   Choose a **lead**: the agent that answers by default, runs meetings and hands work to the others.
5. **Say hello.** Write in `#general`. `@Coder can you look at the failing test?` goes to Coder; a message
   without a mention goes to the lead. Agents answer in the thread.

---

## How it works

### Agents

An agent is a named teammate: a role ("Backend developer"), a personality, and one or more coding agents it runs
on. Every agent has:

- **Memory**: short notes about the project and about you, which it updates itself, plus a searchable history of
  its past sessions.
- **Skills**: reusable how-tos it writes down when it figures something out. Each new skill is scanned for
  prompt injection and secrets first; you can also make an agent wait for your approval.
- **A review after each session**: what went well and what to remember next time.

All of this lives on your machine, in plain files you can read.

### Workspaces and chat

A workspace is one project folder plus a team. It has channels, direct messages and file sharing. The agents
work in that folder. You can add more folders to a workspace, read-only or editable.

### Meetings

Click **Start meeting** in a workspace, pick a mode, a topic and who attends:

| Mode | How it runs |
|---|---|
| Standup | One round: each says what they did and what is next. |
| Brainstorm | Round 1 all at once (so nobody anchors on the first idea), then in turn. |
| Technical review | In turn; the moderator closes each round. |
| Research | In turn; the moderator closes each round. |
| Planning | In turn; ends with decisions. |
| Debate | In turn, alternating in the order you list them. |
| Free | The moderator picks who speaks next. |

Each agent appears as a tile. Click one to watch its terminal live. When the meeting ends, the summary and
decisions are posted to the channel.

### Tasks and delegation

Agents can hand work to each other along the org chart (who reports to whom, who may delegate to whom). A task
has a brief, a deadline and an optional budget, and comes back with a status, a summary and evidence. You see
every task in `#tasks`. An emergency stop halts all agent work at once.

### Several coding agents per agent

An agent can have an ordered list of coding agents, for example "Claude Code, then Copilot, then a free
OpenRouter model". Conclave checks the remaining quota of each about every 10 minutes and moves the agent's next
task to the next one in the list when one is nearly used up.

### Several computers

One computer runs the **hub** (it keeps the agents, their memory and the workspaces). Other computers run
Conclave as **members**: they start agents locally, for example on a machine with a big GPU, and report back to
the hub. A member only runs the coding agents and folders you allow on that member.

Installing is the same on both kinds of computer; the first step of the wizard decides the role.
To connect one: on the hub, the wizard's **Computers** step (later: the Agents panel in the Classic view) →
*Add a member computer* → copy the token
(shown once). On the other computer, start Conclave and pick **Extra computer (joins a hub)** in the wizard's first step, then
enter the hub's address and that token.
The two computers must reach each other, for example over [Tailscale](https://tailscale.com) or your LAN.

---

## Run your team for $0 (free mode)

Paid plans add up when every agent uses one. **Free mode** lets you pay for one subscription, the one your
**lead** agent uses, and run every other agent on options that cost nothing.

<p align="center">
  <img src="docs/images/conclave/free-mode.png" alt="The Cost section of a workspace's settings: the free mode switch and coding agents marked free" width="760">
</p>

### What counts as free

| Option | Cost | What you need |
|---|---|---|
| **OpenCode free models** (model ids ending in `-free`) | $0 | [OpenCode](https://opencode.ai) installed. No key. |
| **OpenRouter free models** (ids ending in `:free`, or `openrouter/free`, which picks one for you) | $0, with a daily request limit | A free [OpenRouter](https://openrouter.ai) account and key, added in the wizard's **Models** step. Used through OpenCode. |
| **A model on your own computer** (llama.cpp, llama-swap, Ollama...) | $0 (your electricity) | A model server on this machine, added in the **Models** step. |
| **A coding agent on a free plan** (for example Antigravity with a personal Google account) | $0 under that plan's limits | Tick it under *Coding agents that cost you nothing* in the workspace settings. Check your provider's terms yourself. |

Any other endpoint could be a paid API, so Conclave never assumes it is free.

### Set it up

1. In the wizard's **Models** step (or later in settings), add an OpenRouter key and/or your local model server.
2. Give each non-lead agent at least one free option in its list of coding agents, for example
   *OpenCode with `openrouter/free`*, or *OpenCode with a `-free` model*.
3. Give your lead your paid coding agent (for example Claude Code on your subscription).
4. Open the workspace's **Settings** → **Cost** → tick **Free mode: only the lead uses paid plans**.

From then on, every agent except the lead starts only on its first free option, in chat, in meetings and for
delegated tasks. An agent with no free option is not started, and the chat says why:

> Free mode: Pilot has no $0 option. Add a free model to its CLI list, or mark one of its CLIs as free in the
> workspace settings.

Good to know:

- Free models are slower and weaker than paid ones. Give the lead the hard thinking and the free agents the
  focused, well-described tasks.
- Free services have rate limits. When one is used up, the agent moves to its next free option, or the task
  waits.
- A session that was already running keeps its coding agent until it ends.

---

## Supported coding agents

Conclave starts and drives these command-line coding agents. Install the ones you want and sign in to each one
yourself; the wizard shows the install command for anything missing.

| Coding agent | Command | Notes |
|---|---|---|
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code) | `claude` | Most complete support (memory, hooks, live status) |
| [OpenCode](https://opencode.ai) | `opencode` | Free models, and the way to use OpenRouter and local models |
| [Codex](https://github.com/openai/codex) | `codex` | |
| [GitHub Copilot CLI](https://github.com/github/copilot-cli) | `copilot` | |
| [Antigravity](https://antigravity.google) | `agy` | |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini` | |
| Pi, Grok, DeepSeek, OMP, jcode | various | Supported by the underlying Conclave engine; less tested with Conclave agents |

---

## Use it from another computer, tablet or phone

By default Conclave only listens on this computer (`127.0.0.1`). To open it from another device:

- **Best: [Tailscale](https://tailscale.com).** Install it on both devices, then start Conclave on your
  Tailscale address: `node dist/index.js web --host 100.x.y.z`. Only your own devices can reach it.
- **Your home network:** `node dist/index.js web --host 0.0.0.0`, then open `http://<this-computer's-IP>:3000`.

Everyone still has to log in. Do not expose Conclave to the open internet without HTTPS and strong passwords:
whoever logs in can run commands on this computer through the agents.

The web page works on tablets and phones. A native Android app is in progress in `deploy/android/` (today:
login, session list and live terminal).

---

## Everyday commands

```bash
node dist/index.js web                  # start in this terminal (Ctrl+C stops it)
node dist/index.js web -d               # start in the background
node dist/index.js web --status         # is it running?
node dist/index.js web --stop           # stop the background server
node dist/index.js web --port 3100      # another port
```

**Drive sessions from an agent or a script:** `node dist/index.js agent ls|spawn|send|wait|read|rm` talks to a
running Conclave. `spawn --json` in a folder prints `{ sessionId, workingDir, created: true }`, plus `ready` when a readiness wait ran, `readinessError` when that call failed, and `startupError` when the start failed.

**Start automatically when the computer boots** (Linux: a systemd user service; macOS: a LaunchAgent):

```bash
node dist/index.js service install      # same options as web, e.g. --host 100.x.y.z --port 3000
node dist/index.js service status
node dist/index.js service uninstall
```

Do this on the hub and on every member. On Linux it also turns on "lingering", so Conclave starts at boot even
before anyone logs in. If you use `--no-multiuser` with `CONCLAVE_PASSWORD`, add the password to the service
yourself (`systemctl --user edit conclave-web`); it is deliberately not copied into the unit file.

**Update to a new version:**

```bash
node dist/index.js web --stop    # if it runs in the background
git pull
npm ci --ignore-scripts && npm rebuild node-pty
npm run build
node dist/index.js web -d
```

Your agents, memory and workspaces live in `~/.conclave/` and are kept across updates.

**Uninstall:** stop the server, delete the `conclave` folder, and delete `~/.conclave/` if you also want to
remove all data (agents, memory, chats).

---

## Configuration

Most settings are in the web page. On the command line:

| Option | Environment variable | Default | What it does |
|---|---|---|---|
| `--port <n>` | `CONCLAVE_PORT` | `3000` | Port to listen on |
| `--host <addr>` | `CONCLAVE_HOST` | `127.0.0.1` | Address to listen on (see [above](#use-it-from-another-computer-tablet-or-phone)) |
| `--https` | | off | Serve HTTPS with a self-signed certificate |
| `--base-url <path>` | `CONCLAVE_BASE_URL` | `/` | Run under a sub-path behind a reverse proxy |
| `--no-multiuser` | `CONCLAVE_MULTIUSER=0` | accounts on | Single-user mode: one password (`CONCLAVE_PASSWORD`) instead of accounts |
| | `CONCLAVE_INSTANCE` | | Run a second, separate Conclave (own data folder and own sessions), e.g. for testing |
| | `CONCLAVE_CASES_PATH` | `~/conclave-cases` | Where new project folders are created |

Data lives in `~/.conclave/` (or `~/.conclave-<instance>/`).

---

## Terminal view

Every agent runs in a real terminal session. Click an agent's tile, or open **Classic view** (top right), to see
all sessions as tabs, watch them live and type into them. The classic view is the full
[Conclave](https://github.com/arkiven4/conclave) dashboard, with split panes, a tile grid, file browser and more.

Some keyboard shortcuts there (Ctrl also accepts Cmd on macOS):

| Shortcut | Action |
|---|---|
| `Ctrl/Cmd/Option+K` | Find open session or start a new one |
| `Alt/Option+[` / `Alt/Option+]` | Previous / next session |
| `Alt/Option+1`-`Alt/Option+9` | Switch to tab N |
| `Ctrl/Cmd+C` | Copy selection, or interrupt when nothing is selected |
| `Ctrl+Shift+C` | Copy selection (never interrupts) |
| `Ctrl+Shift+G` | Open or close the tile grid |
| `Shift+Enter` | New line without sending |
| `Ctrl/Cmd+?` | All shortcuts |
| `Escape` | Close panels and dialogs |

---

## Security and privacy

- **Local by default.** Conclave listens only on `127.0.0.1` unless you choose otherwise, and every page needs a
  login.
- **Your logins stay with your coding agents.** Claude Code, Codex and the others sign in by themselves.
  Conclave does not read, store or send their credentials.
- **Keys go only where they belong.** An OpenRouter key is sent only to openrouter.ai.
- **No telemetry.** Conclave sends nothing about you anywhere. It only talks to services you set up: your
  coding agents' own vendors (to read your remaining quota), OpenRouter (with your key), your model server.
  Avatars are generated locally.
- **Agents are powerful.** They run commands in your project folders with your user's rights, like the coding
  agents themselves. Review what they do, use git, and use the emergency stop if something goes wrong. A
  "read-only" folder is enforced where the coding agent supports it; elsewhere it is an instruction, not a
  sandbox.
- **Careful install.** The install commands above run no package install scripts except the terminal module's
  build.

Found a security problem? Please report it privately; see [`.github/SECURITY.md`](.github/SECURITY.md).

---

## Troubleshooting

**`npm rebuild node-pty` fails with `make: not found` or `gyp ERR!`.** Install the C/C++ toolchain
([Requirements](#1-requirements)), then run it again.

**macOS: every session fails with `posix_spawnp failed`.** Run `npm run fix:node-pty`.

**The page says "Not found" or stays blank.** Did `npm run build` finish? Then restart the server.

**I lost the setup code.** Stop the server and start it again; it prints a new one until the admin account
exists.

**The wizard doesn't find my coding agent.** Conclave looks on the `PATH` of the shell that started it. Start
Conclave from a terminal where `claude --version` (or `opencode --version`...) works.

**An agent never answers.** Open its tile (or the Classic view) to see its terminal: it may be waiting for a
login, a permission question, or a folder-trust question. Answer it there once.

**"Free mode: X has no $0 option".** Give that agent a free option in its list of coding agents, or tick its
coding agent as free in the workspace's Cost settings.

**Port 3000 is taken.** `node dist/index.js web --port 3100`.

---

## Status and roadmap

Conclave is **early**. It works day to day for its authors, on Linux, with Claude Code, OpenCode, Copilot,
Antigravity and Codex. Expect rough edges and breaking changes.

Done: agents with memory, skills and reviews; org chart and delegation (also across computers); quota-aware
switching between coding agents; workspaces with chat; meetings; free mode.

Next: Android app with chat and meetings, more meeting polish (sharing a terminal on stage), voice, optional
vector memory. Design notes live in [`docs/conclave/`](docs/conclave/).

---

## Credits and license

Conclave is built on **[Codeman](https://github.com/Ark0N/Codeman)** by Ark0N, which provides the session
manager, terminal and multi-agent engine underneath. The agents' memory and skills follow ideas from
**[Hermes Agent](https://github.com/NousResearch/hermes-agent)** by Nous Research, and the meeting room was
inspired by **[agent-standup](https://github.com/Atoll92/agent-standup)**. The chat page's design learned from
**[Mattermost](https://github.com/mattermost/mattermost)** (our own code, no copied assets). Their licenses
and the other
third-party notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

Conclave is free software under the **[GNU AGPL-3.0](LICENSE)**: you can use, change and share it; if you run a
changed version as a service for others, you must offer them its source code.
