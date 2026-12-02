---
name: code-review
description: Review a diff and report findings with severity, place and a failing case.
---

# Code review

1. Read the task, then `git status` and the diff. Big diff: one file at a time, `git diff -- <file>`. No diff: read every named file from first to last line.
   Report every problem in those files, also in functions the task does not mention.
2. For each changed function, read its callers too. Most bugs are between files.
3. Look for, in this order:
   - Wrong result: edge cases (empty, zero, null, last item, duplicate, time zone), inverted condition, missing await
   - Data loss or leak: SQL or shell text built from input, password or secret returned or logged, overwrite, missing transaction, missing permission check
   - Broken callers: changed signature, removed field, changed default
   - Failure path: error swallowed, resource not closed, no timeout
   - Missing: a part of the task, a test for new logic, docs that are now wrong
4. Run the tests and the linter. Note failures that also fail without the change.
   Write one line per function in those files, all of them: `find_user: SQL from input; returns password` or `save: ok`.
5. For each finding build an input that breaks it. Cannot: make it a question.
6. Report. Severity: blocker (wrong, unsafe, loses data), major (breaks a real case), minor.

Format: `major src/cart.ts:42 - total() adds tax twice when coupon is set. Input: price 10, coupon 5 -> 16.5, expected 5.5. Fix: tax after discount.`
Bad: "Consider refactoring this." 

End with: verdict, what you ran, what you did not read.
Adapted from Hermes Agent `requesting-code-review` (MIT).
