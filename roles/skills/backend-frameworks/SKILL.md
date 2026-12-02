---
name: backend-frameworks
description: Traps and checks for Node, FastAPI, Laravel and Go servers. Use the section of the project's framework.
---

# Backend frameworks

**Node (Express, Fastify, Nest):** await every promise; an unhandled rejection kills or hangs a request. Express 4 does not catch async errors. Never block the event loop (sync fs, big JSON, heavy loops). Validate with the project's schema library. Check: type check, tests, start the server, call it.

**FastAPI:** `async def` must not call blocking code (requests, sync DB drivers); use `def` or an async client. Pydantic models for input AND output (`response_model` stops leaks). One DB session per request through `Depends`, closed in `finally`. Check: pytest, `/docs` loads, call it.

**Laravel:** validate in a FormRequest; authorize with a Policy. Avoid N+1 (`with()`), mass assignment (`$fillable`), and raw SQL with user input. Use a migration, never a hand edit of the schema. Long work goes to a queue. Check: `php artisan test`, then the project's linter.

**Go:** check every error and wrap with `%w`. Pass `context.Context` first and honor cancel. Close bodies and rows. Guard shared state; run `go test -race ./...`. `go vet ./...` must be clean.

All: config from the environment, secrets never in code or logs, timeouts on every outgoing call.
