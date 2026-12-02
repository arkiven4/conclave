---
name: security-review
description: Check a change or project for common security holes.
---

# Security review

Only on code the user owns or asked you to check. Read-only unless told to fix.

1. List the entry points in the change: routes, forms, uploads, webhooks, CLI args, files, model output.
2. For each, follow the data to where it is used:
   - SQL or NoSQL built from strings; shell built from strings; `eval`, unsafe YAML or pickle load
   - HTML written without escaping; redirects and fetches to a user-given URL; file paths with `..`
3. Access: signed in? allowed? allowed for THIS record (change the id and try)?
4. Secrets: in the repo, in logs, in error answers, in the client bundle. Report the place, never print the value.
5. Sessions: cookie flags, CSRF on state changes, password hashing (argon2, bcrypt or scrypt), rate limit on login.
6. Dependencies: the project's audit command. Report only reachable high ones.
7. Severity by impact and reach. Each finding: place, attack in one sentence, fix.

No working exploit code in reports. A leaked key must be rotated; deleting it from git is not enough.
