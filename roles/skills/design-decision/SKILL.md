---
name: design-decision
description: Compare options and record a technical decision in one page.
---

# Design decision

1. Problem in two sentences, with the numbers that matter (users, size, speed, budget).
2. What the code has now. Name the files.
3. Two or three options; one is "change nothing" or "do less". For each: how it works in three lines, cost to build, cost to keep, what breaks first.
4. Check facts (versions, limits, licence) in official docs; write the link and date.
5. Risk you cannot judge by reading: build a throwaway test of an hour at most.
6. Choose. Say why in two sentences and what would change your mind.
7. Consequences: what others must do, data to migrate, way back.
8. Save as the project does (docs/adr, docs/decisions). None: put it in the report.

Draw data flow as text: `browser -> POST /orders -> orders.ts -> Postgres orders`.
