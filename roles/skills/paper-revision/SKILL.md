---
name: paper-revision
description: Turn peer reviews into tracked manuscript edits and verify every rebuttal promise is kept.
---

# Paper revision

1. Number every reviewer point (`R1.1`, `R1.2`, ...) and classify: must-fix (flaw/missing experiment), clarify (writing/figure), or disagree (with evidence).
2. Map each point to an exact manuscript section, table, or figure before editing.
3. Run any promised new experiments or analyses first; copy verified numbers from output files.
4. Edit the manuscript with clear scope: fix the root ambiguity, add limitations honestly, and re-check page/word limits.
5. Audit the rebuttal against the diff: every "we added/clarified X in Section Y" must match the real revised text.
6. Re-run `citation-check` and `latex-build` after all edits settle.
