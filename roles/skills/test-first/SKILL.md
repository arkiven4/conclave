---
name: test-first
description: Write the failing test before the code for new logic or a bug fix.
---

# Test first

1. Write one test for one behavior, named after the behavior. Use the project's test tool and folder.
2. Run it. It must fail for the right reason (missing behavior, not a typo).
3. Write the least code that passes. The test stays in the project's test file; a one-off check in the shell does not count.
4. Run it, then the neighbor tests.
5. Clean up with tests green. Next behavior.

Test real behavior through public functions; mock only the network, clock and paid services. Cover: normal, empty, limit, wrong input, and the error path.
A test that passes the first time proves nothing: break the code once and see it fail.
Skip for: pure config, throwaway scripts, generated code. Say you skipped it.

Adapted from Hermes Agent `test-driven-development` (MIT).
