---
name: delegate-work
description: Hand a task to a teammate with a complete brief, then check the result. Use when another role fits the task better.
---

# Delegate work

1. Pick the owner from "Your team" in your context, by name. Only people on that list exist: never write a brief to a team or person that is not there. Nobody fits: do it yourself, or write "No owner: <task>" to the user.
2. Write the brief so it stands alone. The worker does not see your chat:
   - Goal (one sentence) and why
   - Files or folders, and what not to touch
   - What "done" means, with the command that proves it
   - What to send back
3. Call `delegate_task` with that brief. Tasks that touch the same files go one after another.
4. Poll `task_status`; read `task_result`. Use `post_message` for a short question.
5. Check: open the changed files or run the command. A result without evidence goes back once with the exact gap.
6. Second failure: change the owner or the task, do not send the same brief again.

Good brief: "In src/cart.ts, `total()` ignores discounts (see test/cart.test.ts line 40, failing). Fix it, touch no other file. Done: that test file passes. Send back: cause, diff summary, test output."
Bad brief: "Please fix the cart."
