---
name: test-design
description: Choose test cases that find bugs and write bug reports others can repeat.
---

# Test design

1. Read the requirement. List inputs, states, and outputs.
2. For each input pick: typical, empty, one, many, lowest and highest allowed, one outside, wrong type, very long, special characters, duplicate.
3. States: first use, after an error, twice in a row, two users at once, permission removed, offline.
4. Put most checks in fast tests, a few through the API, one or two through the UI.
5. Make tests repeatable: own data, fixed clock and seed, no order between tests, no sleep (wait for a condition).
6. Run. Failure: repeat it twice before you report.
7. Bug report: title (what is wrong, where), steps, expected, actual, version, severity, evidence (log line, file).

Good title: "Cart total ignores coupon when quantity is 0". Bad: "Cart broken".
Report coverage by requirement: passed, failed, not tested.
