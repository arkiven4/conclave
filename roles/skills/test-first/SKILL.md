---
name: test-first
description: Write the failing test before the code for new logic or a bug fix.
---

# Test first

1. Write one focused test for one behavior, named after what it proves. Place it in the project's test suite.
2. Run it first and confirm it fails for the right reason (missing behavior, not a syntax/import typo).
3. Write the smallest clean code that makes the test pass. A one-off shell command does not replace a committed test.
4. Re-run the test, then run neighbor/related tests to catch regressions.
5. Refactor with tests green, then repeat for the next behavior.

Rules:
- Test real behavior through public APIs; mock only external network, clocks, and paid services.
- Cover: happy path, empty/zero, boundary/max, invalid input, permission denied, and failure/timeout path.
- Isolate state: bind ephemeral ports (`0`), use temp dirs, and clean up timers/handles in `afterEach`.
- A test that passes before the fix proves nothing: verify it fails when the bug is present.
- Skip only for pure config, throwaway scripts, or generated code—and state explicitly that you skipped it.

Adapted from Hermes Agent `test-driven-development` (MIT).
