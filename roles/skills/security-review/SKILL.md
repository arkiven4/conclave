---
name: security-review
description: Check a change or project for common security holes.
---

# Security review

Only audit code the user owns or asked you to check. Stay read-only unless told to fix.

1. Map all entry points in the change: HTTP routes, forms, file uploads, webhooks, CLI args, env/files, and LLM/agent tool outputs.
2. Trace untrusted input to sinks:
   - Injection: SQL/NoSQL string concatenation, shell commands (`exec`/`spawn` with shell), `eval`, unsafe YAML/pickle.
   - XSS & templates: unescaped HTML (`innerHTML`, `dangerouslySetInnerHTML`), SVG/markdown rendering.
   - SSRF & paths: server-side fetches to user URLs (block private/loopback IPs), file paths with `..` or symlink traversal (`realpath` check against root).
3. Auth & IDOR: verify authentication AND record-level authorization on every endpoint (changing an ID in URL/body must return 403/404).
4. Secrets & leaks: check repo, logs, error responses, and client bundles. Report file:line only—never print secret values.
5. Sessions & auth: `HttpOnly`/`Secure`/`SameSite` cookies, CSRF protection on state changes, `argon2`/`bcrypt`/`scrypt` for passwords, rate limits on login/reset.
6. Dependencies: run the project's audit command; report reachable high/critical issues.
7. Rank by impact and exploitability. Each finding: `severity | path:line | attack vector (1 sentence) | concrete fix`.

Never include working exploit payloads in reports. A leaked key must be rotated; removing it from git history is not enough.
