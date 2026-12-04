---
name: write-requirements
description: Write short, testable requirements from a wish.
---

# Write requirements

1. State the goal in one sentence: who does what, to achieve what outcome.
2. Inspect the existing product first: list nearby features, reuse candidates, and constraints.
3. Write numbered, testable requirements: `"When <trigger/state>, the system <behavior>."` Pair each with a check.
4. Cover edge cases systematically: empty state, invalid input, missing permission, offline/timeout, large list, and undo/cancel.
5. Define limits and targets: supported platforms, retention, max sizes, and latency/resource bounds.
6. List at least two explicit non-goals (out of scope) to prevent scope creep.
7. Surface at most three open questions, each with a recommended default; mark remaining assumptions `"assumed"`.

Good: "When upload > 10 MB, show `'Too large (max 10 MB)'` and preserve form inputs. Check: upload 11 MB file."
Bad: "Upload should be user friendly."
