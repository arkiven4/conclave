---
name: backend-frameworks
description: Traps and checks for Node, FastAPI, Laravel and Go servers. Use the section of the project's framework.
---

# Backend frameworks

**Node (Express, Fastify, Nest):** await every promise; unhandled rejections hang or crash requests. Express 4 does not catch async errors. Never block the event loop (no sync fs, huge JSON parse, or tight CPU loops). Validate input with the project's schema (Zod/TypeBox) and strip unknown fields. Check: `tsc --noEmit`, lint, tests, start server, hit the route.

**FastAPI:** `async def` must never call blocking I/O (`requests`, sync DB drivers); use `def` or an async client (`httpx`). Use Pydantic models for both input AND output (`response_model` prevents field leaks). Scope one DB session per request via `Depends` and close in `finally`. Check: `pytest`, `/docs` renders, live request.

**Laravel:** validate in a `FormRequest`; authorize with a `Policy`. Prevent N+1 (`with()`), mass assignment (`$fillable`), and raw SQL interpolation. Schema changes go in migrations, never manual DB edits. Offload slow I/O to queues. Check: `php artisan test`, linter.

**Go:** check every error and wrap with `%w`. Pass `context.Context` first and honor cancellation. Close HTTP bodies and SQL rows (`defer`). Guard shared maps/state with mutexes; run `go test -race ./...` and `go vet ./...`.

**All servers:**
- Config from env; never hardcode or log secrets/tokens.
- Set explicit timeouts on every outbound HTTP, DB, and subprocess call.
- Bound list endpoints (`limit`/`offset` or cursor) and rate-limit auth/expensive routes.
- Clean up timers, file handles, and stream listeners on shutdown/disconnect.
