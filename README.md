<p align="center"><img src="src/web/public/conclave/logo.png" alt="Conclave logo" width="128"></p>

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

## Table of Contents

- [Features](#features)
- [Install](#install)
  - [Without Docker (Native Linux / macOS)](#option-a-without-docker-native-linux--macos)
  - [With Docker](#option-b-with-docker)
- [First steps](#first-steps)
- [Remote access (Phone & other computers)](#open-it-from-your-phone-or-another-computer)
  - [HTTPS over Tailscale](#option-a-https-over-tailscale-recommended)
  - [Self-signed HTTPS](#option-b-conclaves-own-https)
  - [Running as a service](#running-as-a-service)
- [Android app & OTA updates](#android-app--ota-updates)
- [Commands](#commands)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Credits and license](#credits-and-license)

## Features

- **A team, not one agent.** Each agent has a name, a role, a memory and the coding agent you pick for it.
- **Team chat.** Channels, direct messages, files. `@mention` an agent, or just write and the lead answers.
- **Meetings.** Standup, brainstorm, review, planning, debate. Ends with a summary and decisions.
- **Delegation.** Agents hand each other tasks along an org chart. One button stops everything.
- **Free mode.** Pay for the lead agent only; everyone else runs on free models.
- **Several computers.** One hub, other machines join it.
- **Self-hosted.** Your code and memory stay on your machine. No telemetry.

<p align="center">
  <img src="docs/images/conclave/meeting.gif" alt="An animated Conclave meeting replay: agent tiles taking turns, the timeline and the meeting transcript" width="900">
</p>

## Install

Choose **Option A (Without Docker)** or **Option B (With Docker)**.

### Option A: Without Docker (Native Linux / macOS)

You need **Linux or macOS**, and:

| | Linux (Debian/Ubuntu) | macOS |
|---|---|---|
| Node.js 22+ | [nodejs.org](https://nodejs.org) | `brew install node` |
| tmux, git | `sudo apt install tmux git` | `brew install tmux git` |
| Build tools | `sudo apt install build-essential python3` | `xcode-select --install` |
| A coding agent, signed in | [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [OpenCode](https://opencode.ai) or [another](docs/conclave/GUIDE.md#supported-coding-agents) | same |

**1. Clone and run setup**

```bash
git clone https://github.com/arkiven4/conclave.git
cd conclave
npm run setup
```

**2. Start Conclave**

```bash
npm run web
```

It prints a **setup code**. Open `http://localhost:3155`, enter the code, create your admin account, and follow the wizard.

**3. Start at boot** (optional). Stop the server with Ctrl+C, then:

```bash
node dist/index.js service install
```

### Option B: With Docker

You need **Docker + Docker Compose v2**.

```bash
git clone https://github.com/arkiven4/conclave.git
cd conclave
bash docker/Start-Conclave.sh
```

Or run `npm run setup -- --docker`. It writes `docker/.env`, builds the image, starts the container, and prints the URL and generated password. Full options and manual Compose steps: [docker/README.md](docker/README.md).

## First steps

1. **New workspace**: pick your project folder and its agents.
2. Write in `#general`: `@Coder can you look at the failing test?`
3. Click **Start meeting** to put several agents in one room.

## Open it from your phone or another computer

Out of the box: `http://<ip>:3155` on your network, or the address from `tailscale ip -4` over
[Tailscale](https://tailscale.com). Everyone has to log in.

Plain HTTP over your network is not encrypted. Pick one of these for HTTPS:

### Option A: HTTPS over Tailscale (recommended)

A real certificate, no browser warning, reachable only by your own devices.

1. Install Tailscale on this computer and on your phone, and sign in to the same account.
2. In the [Tailscale admin console](https://login.tailscale.com/admin/dns), turn on **MagicDNS** and
   **HTTPS Certificates**. Your computer's Tailscale name then appears in a public certificate log.
3. Start Conclave on this computer only, so HTTPS is the only way in from outside:

   ```bash
   node dist/index.js web --host 127.0.0.1
   ```

4. In another terminal, turn on HTTPS (it stays on after a reboot; add `sudo` if it says access denied):

   ```bash
   tailscale serve --bg 3155
   ```

5. Open the address it prints, like `https://my-pc.example.ts.net`. To undo: `tailscale serve reset`
   (this removes every serve setting on this computer).

### Option B: Conclave's own HTTPS

No Tailscale needed. Conclave makes its own certificate, so each browser warns once.

1. Install `openssl` if you don't have it, then start with `--https`:

   ```bash
   node dist/index.js web --https
   ```

2. Open `https://<ip>:3155`, also on this computer (`https://localhost:3155`). Accept the warning.

Other computers can't join this hub with the self-made certificate; use option A for that.

**Have your own certificate?** Save it as `~/.conclave/certs/server.crt` and `server.key`, then restart. For a
domain name, also set `CONCLAVE_ALLOWED_HOSTS=your.domain` where Conclave starts.

### Running as a service

Reinstall it with the same option:

```bash
node dist/index.js service uninstall
node dist/index.js service install --host 127.0.0.1    # option A
node dist/index.js service install --https             # option B
```

Run only one of the two `install` lines. Agents keep running.

Whoever logs in can run commands on this computer: use strong passwords, and do not open the port to the public
internet.

## Android app & OTA updates

The native Kotlin/Compose tablet client lives in `deploy/android/` (Android 10+, `minSdk 29`, no Google services
needed).

**1. Build the APK**

```bash
cd deploy/android
JAVA_HOME=/usr/lib/jvm/java-21-openjdk ./gradlew assembleRelease
# Output: deploy/android/app/build/outputs/apk/release/app-release.apk
```

**2. First-time install**

Sideload `app-release.apk` once via USB (`adb install deploy/android/app/build/outputs/apk/release/app-release.apk`) or
copy it to the tablet and open it.

> **Signing key:** Android requires every OTA update to use the **same signing certificate** as the installed app.
> Release builds currently use the local debug keystore in `deploy/android/app/build.gradle.kts`; keep building from
> the same keystore (or configure a shared release keystore) so updates install in-place.

**3. Host OTA updates on the server**

Bump `versionCode` and `versionName` in `deploy/android/app/build.gradle.kts`, then build and upload with
`scripts/publish-android-ota.mjs` (reads version metadata from `output-metadata.json` automatically):

```bash
node scripts/publish-android-ota.mjs --build --token <admin-device-token> --notes "Bug fixes"
```

Connected tablets see an update banner automatically (and can also check manually in **Settings → App updates**). On the
first OTA update, Android prompts once to allow **Install unknown apps** for Conclave.

## Commands

| Command | What it does |
|---|---|
| `node dist/index.js web` | Start (Ctrl+C stops) |
| `node dist/index.js web -d` | Start in the background |
| `node dist/index.js web --stop` | Stop the background server |
| `node dist/index.js service install` | Start at every boot |
| `node dist/index.js service uninstall` | Undo that |

**Update** (service): `git pull && npm ci --ignore-scripts && npm rebuild node-pty && npm run build`, then
`systemctl --user restart conclave-web` (macOS: `launchctl kickstart -k gui/$(id -u)/com.conclave.web`).

**Uninstall**: remove the service, delete the `conclave` folder, and `~/.conclave/` (your data).

## Documentation

- [Guide](docs/conclave/GUIDE.md): first run, meetings, free mode, several computers, all options
- [Troubleshooting](docs/conclave/GUIDE.md#troubleshooting)
- [Security and privacy](docs/conclave/GUIDE.md#security-and-privacy) · [Report a vulnerability](.github/SECURITY.md)
- [Design notes](docs/conclave/)

## Contributing

Issues and pull requests are welcome. Conclave is early: expect rough edges. Run `npm run dev` to start from
source, `npx prettier --write <file>` (or `npm run format`) before committing (the pre-commit hook checks formatting),
and `npm test` before you open a pull request. See the [roadmap](docs/conclave/GUIDE.md#status-and-roadmap).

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
