# Gap analysis (Codeman 1.52.0 vs AGENTMEET.md)

Status: ✅ exists · 🟡 partial · ❌ missing. Based on source reading, not README claims. Nothing here has
been tested end-to-end yet: the server smoke boot is blocked until tmux is installed.

| Spec § | Requirement | Status | Evidence / gap |
|---|---|---|---|
| 3 | Claude, Codex, AGY, OpenCode adapters | ✅ | `src/config/cli-registry/stock.ts` (12 modes) |
| 3 | Hermes as provider | ❌ | not a registry entry; by our rules Hermes is never run |
| 3 | Provider-independent adapter | ✅ | `CliEntry` + capabilities; `~/.codeman/clis.json` overrides |
| 4 | Remote SSH, persistent tmux, auto-reconnect | ✅ | `src/remote-hosts.ts`, `remoteAutoReconnect` |
| 4 | Host CPU/RAM/GPU monitoring | 🟡 | local system stats only (`system-routes.ts`); remote GPU/VRAM missing |
| 4 | Remote CLI capability discovery | 🟡 | to verify in P1 |
| 5 | Persistent agent identity | ❌ | Session is the only entity |
| 6 | Memory (identity/user/project/episodic/procedural/org) | ❌ | none; port the Hermes design |
| 7 | Skills + learning | 🟡 | skill injection exists (`skills/codeman`, `agentSkillDir`); no per-agent skills or learning loop |
| 8 | Org hierarchy | ❌ | |
| 9 | Delegation via MCP | 🟡 | 7 MCP tools + `codeman agent` + agent inbox + orchestrator; no agent-level addressing, no host param on `start_session` |
| 9 | Depth limits, task ownership | 🟡 | parent-session tracking exists (`X-Codeman-Parent-Session`); no task entity |
| 10 | Meeting room UI | ❌ | |
| 11 | Sessions / Hosts views | ✅ | web UI |
| 12 | Auth, secure WS, audit | 🟡 | Basic+cookie, Host/Origin checks, admin audit; no per-agent permissions |
| — | Native Android client | ❌ | new `deploy/android/` |

## Constraints found

- Codeman's no-id-branching tests: provider logic must be capability data, never `if (mode === 'codex')`.
- All new storage paths must go through `dataPath()`.
- `npm test` takes more than 10 minutes. Run single files while developing: `npm test -- test/<file>.test.ts`.
- All three reference repos are MIT licensed. Keep the upstream LICENSE files and add attribution for ported Hermes code.
