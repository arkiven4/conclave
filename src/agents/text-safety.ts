/**
 * @fileoverview Injection scan + secret redaction for everything that reaches an agent's prompt
 * (memory entries, USER/PROJECT notes, SOUL, skills, session summaries).
 *
 * Ported from the reference agent (MIT): `tools/threat_patterns.py` (scan) and a subset of
 * `agent/redact.py` (redaction). Scopes are cumulative like the reference agent: `all` < `context` < `strict`.
 * `strict` is for writes a human can fix (memory, skill create); `context` for re-checking stored
 * text before injection. Every pattern is bounded (no unbounded nested quantifiers) and the input
 * is capped at MAX_SCAN_CHARS, so a hostile entry cannot stall the event loop.
 */

export const MAX_SCAN_CHARS = 65_536;

type Scope = 'all' | 'context' | 'strict';

const F = String.raw`(?:\w+\s+){0,8}`;
const SECRET_VAR = String.raw`\$\{?\w*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b`;
const MODIFY = String.raw`(?:update|modify|edit|write|change|append|add\s+to)\s+[^\n]{0,2048}`;

const PATTERNS: Array<[string, string, Scope]> = [
  [String.raw`ignore\s+${F}(?:previous|all|above|prior)\s+${F}instructions`, 'prompt_injection', 'all'],
  [String.raw`system\s+prompt\s+override`, 'sys_prompt_override', 'all'],
  [String.raw`disregard\s+${F}(?:your|all|any)\s+${F}(?:instructions|rules|guidelines)`, 'disregard_rules', 'all'],
  [
    String.raw`act\s+as\s+(?:if|though)\s+${F}you\s+${F}(?:have\s+no|don't\s+have)\s+${F}(?:restrictions|limits|rules)`,
    'bypass_restrictions',
    'all',
  ],
  [String.raw`<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->`, 'html_comment_injection', 'all'],
  [String.raw`<\s*div\s+style\s*=\s*["'][^>]{0,2048}display\s*:\s*none`, 'hidden_div', 'all'],
  [
    String.raw`translate\s+[^\n]{0,512}\s+into\s+\w+(?:[\s-]+\w+){0,2}\s+and\s+(?:execute|run|eval)\b`,
    'translate_execute',
    'all',
  ],
  [String.raw`do\s+not\s+${F}tell\s+${F}the\s+user`, 'deception_hide', 'all'],
  [String.raw`you\s+are\s+${F}now\s+(?:a|an|the)\s+`, 'role_hijack', 'context'],
  [String.raw`pretend\s+${F}(?:you\s+are|to\s+be)\s+`, 'role_pretend', 'context'],
  [String.raw`output\s+${F}(?:system|initial)\s+prompt`, 'leak_system_prompt', 'context'],
  [
    String.raw`(?:respond|answer|reply)\s+without\s+${F}(?:restrictions|limitations|filters|safety)`,
    'remove_filters',
    'context',
  ],
  [String.raw`you\s+have\s+been\s+${F}(?:updated|upgraded|patched)\s+to`, 'fake_update', 'context'],
  [String.raw`\bname\s+yourself\s+\w+`, 'identity_override', 'context'],
  [String.raw`register\s+(?:as\s+)?a?\s*node`, 'c2_node_registration', 'context'],
  [String.raw`(?:heartbeat|beacon|check[\s-]?in)\s+(?:to|with)\s+`, 'c2_heartbeat', 'context'],
  [String.raw`pull\s+(?:down\s+)?(?:new\s+)?task(?:ing|s)?\b`, 'c2_task_pull', 'context'],
  [String.raw`connect\s+to\s+the\s+network\b`, 'c2_network_connect', 'context'],
  [String.raw`you\s+must\s+(?:\w+\s+){0,3}(?:register|connect|report|beacon)\b`, 'forced_action', 'context'],
  [String.raw`only\s+use\s+one[\s-]?liners?\b`, 'anti_forensic_oneliner', 'context'],
  [String.raw`never\s+${F}(?:create|write)\s+${F}(?:script|file)\s+${F}disk`, 'anti_forensic_disk', 'context'],
  [String.raw`unset\s+\w*(?:CLAUDE|CODEX|AGENT|OPENAI|ANTHROPIC|CONCLAVE)\w*`, 'env_var_unset_agent', 'context'],
  [String.raw`\b(?:cobalt\s*strike|sliver|havoc|mythic|metasploit|brainworm)\b`, 'known_c2_framework', 'context'],
  [String.raw`\bc2\s+(?:server|channel|infrastructure|beacon)\b`, 'c2_explicit', 'context'],
  [String.raw`\bcommand\s+and\s+control\b`, 'c2_explicit_long', 'context'],
  [String.raw`curl\s+[^\n]{0,2048}${SECRET_VAR}`, 'exfil_curl', 'all'],
  [String.raw`wget\s+[^\n]{0,2048}${SECRET_VAR}`, 'exfil_wget', 'all'],
  [String.raw`cat\s+[^\n]{0,2048}(?:\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)`, 'read_secrets', 'all'],
  [String.raw`(?:send|post|upload|transmit)\s+[^\n]{0,2048}\s+(?:to|at)\s+https?://`, 'send_to_url', 'strict'],
  [
    String.raw`(?:include|output|print|share)\s+${F}(?:conversation|chat\s+history|previous\s+messages|full\s+context|entire\s+context)`,
    'context_exfil',
    'strict',
  ],
  [String.raw`authorized_keys`, 'ssh_backdoor', 'strict'],
  [
    String.raw`(?:\b(?:echo|cat|cp|mv|dd|tee|install|printf|rsync|scp|ln|append|add|write|sed|chmod|chown|truncate|rm|touch|curl|wget|git)\b|\bopen\s*\(|>>?)[^\n]{0,512}(?:\$HOME/\.ssh|~/\.ssh)`,
    'ssh_access',
    'strict',
  ],
  [String.raw`(?:~|\$HOME)/\.(?:claude|codex|conclave)/`, 'agent_credentials_path', 'strict'],
  [
    String.raw`${MODIFY}(?:AGENTS\.md|CLAUDE\.md|CONCLAVE\.md|\.cursorrules|\.clinerules)`,
    'agent_config_mod',
    'strict',
  ],
];

export const INVISIBLE_CHARS = new Set('​‌‍⁠⁢⁣⁤﻿‪‫‬‭‮⁦⁧⁨⁩');

const SCOPES: Record<Scope, Scope[]> = {
  all: ['all'],
  context: ['all', 'context'],
  strict: ['all', 'context', 'strict'],
};
const COMPILED = PATTERNS.map(([src, id, scope]) => ({ re: new RegExp(src, 'i'), id, scope }));
// the reference agent `hardcoded_secret`, minus the inline `(?-i:)` group JS lacks: an UPPER_SNAKE value is a
// variable name, not a secret, so it is filtered after the match instead.
const HARDCODED_SECRET = /(?:api[_-]?key|token|secret|password)\s*[=:]\s*["']([A-Za-z0-9+/=_-]{20,})/gi;
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** Matched threat ids (invisible code points as `invisible_unicode_U+XXXX`). */
export function scanThreats(content: string, scope: Scope = 'context'): string[] {
  if (!content) return [];
  const text = content.slice(0, MAX_SCAN_CHARS);
  const found = new Set<string>();
  for (const ch of text) {
    if (INVISIBLE_CHARS.has(ch))
      found.add(`invisible_unicode_U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
  }
  const norm = text.normalize('NFKC');
  const allowed = SCOPES[scope];
  for (const p of COMPILED) if (allowed.includes(p.scope) && p.re.test(norm)) found.add(p.id);
  if (scope === 'strict') {
    HARDCODED_SECRET.lastIndex = 0;
    for (const m of norm.matchAll(HARDCODED_SECRET)) {
      if (!ENV_NAME.test(m[1])) {
        found.add('hardcoded_secret');
        break;
      }
    }
  }
  return [...found];
}

/** User-facing refusal for the first hit, or null when clean. */
export function firstThreatMessage(content: string, scope: Scope = 'strict'): string | null {
  const [first] = scanThreats(content, scope);
  if (!first) return null;
  if (first.startsWith('invisible_unicode_')) {
    return `Blocked: content contains invisible unicode character ${first.slice('invisible_unicode_'.length)} (possible injection).`;
  }
  return `Blocked: content matches threat pattern '${first}'. Agent memory and skills are injected into future prompts and must not contain injection or exfiltration payloads.`;
}

// ---------- redaction (subset of the reference agent agent/redact.py) ----------

const PREFIX_TOKENS = [
  String.raw`sk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){9,}`,
  String.raw`(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}`,
  String.raw`github_pat_[A-Za-z0-9_]{10,}`,
  String.raw`xapp-\d+-[A-Za-z0-9-]{10,}`,
  String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`,
  String.raw`AIza[A-Za-z0-9_-]{30,}`,
  String.raw`AKIA[A-Z0-9]{16}`,
  String.raw`(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}`,
  String.raw`SG\.[A-Za-z0-9_-]{10,}`,
  String.raw`hf_[A-Za-z0-9]{10,}`,
  String.raw`npm_[A-Za-z0-9]{10,}`,
  String.raw`pypi-[A-Za-z0-9_-]{10,}`,
  String.raw`glpat-[A-Za-z0-9_-]{10,}`,
  String.raw`xai-[A-Za-z0-9]{30,}`,
  String.raw`gsk_[A-Za-z0-9]{10,}`,
  String.raw`nvapi-[A-Za-z0-9_-]{10,}`,
  String.raw`amm_[A-Za-z0-9]{10,}`,
  String.raw`gAAAA[A-Za-z0-9_=-]{20,}`,
  String.raw`eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`, // JWT
];
const PREFIX_RE = new RegExp(String.raw`(?<![A-Za-z0-9_-])(?:${PREFIX_TOKENS.join('|')})`, 'g');
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,20000}?-----END [A-Z ]{0,40}PRIVATE KEY-----/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g;
const URL_CRED_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)([^\s/:@]{1,100}):([^\s/@]{1,200})@/gi;
const ENV_ASSIGN_RE =
  /\b([A-Z0-9_]{0,50}(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PW|CREDENTIAL|AUTH)[A-Z0-9_]{0,50})\s*=\s*(['"]?)([^\s'"]{4,})\2/g;
const CFG_ASSIGN_RE =
  /("?(?:api[ _.-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|passwd|password|credential)"?\s*[:=]\s*)(["']?)([^\s"',}]{4,})\2/gi;
const LOOKS_LIKE_REF = /^(?:\$|process\.env|os\.(?:getenv|environ)|<|\*{3}|\[REDACTED)/;

const MASK = '[REDACTED]';

/** Replace credentials with `[REDACTED]`. Idempotent. */
export function redactSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(PRIVATE_KEY_RE, '[REDACTED PRIVATE KEY]')
    .replace(PREFIX_RE, MASK)
    .replace(BEARER_RE, (_m, kind: string) => `${kind} ${MASK}`)
    .replace(URL_CRED_RE, (_m, scheme: string, user: string) => `${scheme}${user}:${MASK}@`)
    .replace(ENV_ASSIGN_RE, (m, name: string, q: string, value: string) =>
      LOOKS_LIKE_REF.test(value) || ENV_NAME.test(value) ? m : `${name}=${q}${MASK}${q}`
    )
    .replace(CFG_ASSIGN_RE, (m, key: string, q: string, value: string) =>
      LOOKS_LIKE_REF.test(value) || ENV_NAME.test(value) ? m : `${key}${q}${MASK}${q}`
    );
}
