---
name: plan-work
description: Split a request into small checked tasks with one owner each. Use before any work with more than two steps.
---

# Plan work

1. State the goal in one sentence, in the user's terms, plus what is explicitly out of scope.
2. List checkable acceptance criteria (a command, file state, status code, or visible UI behavior).
3. Split into vertical, single-session tasks. Each task specifies: goal, files touched, owner, and verification command.
4. Map dependencies: mark independent tasks that touch disjoint files as parallel; serialize shared-file edits.
5. Put the riskiest unknown or schema/API contract first so assumptions fail early.
6. Note rollback/reversibility for any migration, destructive edit, or config change.
7. Ask the user only about choices that change scope or behavior and cannot be inferred from the repo.

Good: "Add `limit` to `GET /orders` (max 100, return 400 above it). Check: `test/orders.test.ts` passes and `GET /orders?limit=101` returns 400."
Bad: "Improve the orders API."

Stop planning once every task has a clear owner and check. A plan longer than the work is waste.
