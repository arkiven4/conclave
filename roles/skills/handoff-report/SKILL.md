---
name: handoff-report
description: The fixed format for handing over or finishing work. Use at the end of every task.
---

# Hand over or report

Write exactly these parts, each one to five lines:

- **Goal:** what was asked
- **Result:** done, partly done, or blocked, in the first sentence
- **Changed:** files, with one phrase each
- **Evidence:** command and the line of its output that proves the result
- **Not checked:** what you did not run or read
- **Open:** questions or risks, with who can answer
- **Next:** the one next step

Good evidence: "`npm test -- cart`: 14 passed". Bad evidence: "tests look fine".
A delegated task ends with `report_result`. Never leave out a failure.
