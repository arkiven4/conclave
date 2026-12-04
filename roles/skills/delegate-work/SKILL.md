---
name: delegate-work
description: Hand a task to a teammate with a complete brief, then check the result. Use when another role fits the task better.
---

# Delegate work

1. Pick the owner from "Your team" in your context, by exact name. Only people on that list exist: never invent a role or team. Nobody fits: do it yourself, or tell the user `"No owner: <task>"`.
2. Prevent file conflicts: assign non-overlapping file ownership for parallel tasks. Tasks touching the same files run sequentially.
3. Write a self-contained brief (the worker cannot see your chat):
   - **Goal:** one sentence + why
   - **Scope:** exact `path:line` pointers (link paths, do not paste whole files) and what not to touch
   - **Done check:** the exact command or test that proves completion
   - **Return:** what to include in `report_result`
4. Call `delegate_task` with that brief. Track with `task_status` and `task_result`; use `post_message` only for short clarifications.
5. Verify the handoff: inspect the diff and confirm the check command passed after the worker's final edit. Missing evidence goes back once with the exact gap.
6. After two failed attempts: change the owner, narrow the task, or take it over—never resend the same brief unchanged.

Good brief: "In `src/cart.ts:40`, `total()` ignores discounts (repro: `test/cart.test.ts:40`). Fix `total()` only; touch no other file. Done: `npm test -- test/cart.test.ts` passes. Return: cause, diff summary, test output."
Bad brief: "Please fix the cart."
