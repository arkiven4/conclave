---
name: plan-work
description: Split a request into small checked tasks with one owner each. Use before any work with more than two steps.
---

# Plan work

1. Write the goal in one sentence, in the user's terms.
2. List what must be true at the end. Each line must be checkable (a command, a file, a number).
3. Split into tasks a worker can finish in one session. Each task: goal, inputs (files), output, check.
4. Order them. Mark which can run at the same time (they touch different files).
5. Name the riskiest unknown and make finding it out the first task.
6. Ask the user only about what changes the plan and cannot be read from the repo.

Good: "Add `limit` to GET /orders, max 100, 400 above it. Check: test file X passes and curl returns 400 for 101."
Bad: "Improve the orders API."

Stop planning when every task has a check. A plan longer than the work is wrong.
