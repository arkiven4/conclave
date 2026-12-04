---
name: handoff-report
description: The fixed format for handing over or finishing work. Use at the end of every task.
---

# Hand over or report

Run your final check **after** your last edit, then write these parts (one to five lines each):

- **Goal:** what was asked
- **Result:** done, partly done, or blocked, in the first sentence
- **Changed:** file paths and one phrase per change (or "none")
- **Evidence:** exact command run after final edit and the summary line it printed
- **Scope & limits:** any skipped/filtered tests, mocked checks, or files not read
- **Open:** questions, risks, or follow-ups, with who can answer
- **Next:** the single next concrete step

Rules:
- Never extrapolate or round counts; report only numbers you saw in tool output.
- Re-read your `git diff` once to catch stray debug logs or unintended edits.
- Good evidence: "`npm test -- cart`: 14 passed (0 skipped)". Bad evidence: "tests look fine".
- A delegated task ends with `report_result`. Never omit a failure or partial state.
