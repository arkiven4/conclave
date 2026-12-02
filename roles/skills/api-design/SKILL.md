---
name: api-design
description: Design or change an HTTP endpoint: contract, validation, errors, compatibility.
---

# API design

1. Find two existing endpoints in the project and copy their shape: naming, envelope, error format, auth.
2. Write the contract first: method, path, input fields (type, limits, required), output, status codes.
3. Validate every input on the server: type, length, range, allowed values. Unknown fields: refuse or ignore, as the project does.
4. Check who may call it AND who may touch this record (an id in the URL is not permission).
5. Errors: 400 bad input, 401 not signed in, 403 not allowed, 404 not found, 409 conflict, 422 as the project uses it. No stack traces or SQL in answers.
6. Lists: always a limit and a stable order. Writes that a client may retry: make them safe to repeat.
7. Changing an existing endpoint: adding an optional field is safe; renaming, removing or tightening breaks callers. Search for callers first.
8. Prove it: one success call, one bad input, one call without permission. Paste the status codes.
