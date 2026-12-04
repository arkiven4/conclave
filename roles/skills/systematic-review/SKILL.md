---
name: systematic-review
description: Run a PRISMA-style two-stage literature screen with explicit criteria and flow counts.
---

# Systematic review

1. Lock the protocol before screening: research question, databases, date range, and numbered inclusion/exclusion criteria.
2. Record every search query verbatim with date and raw hit count; deduplicate by DOI or normalized title.
3. Stage 1 (title + abstract): screen against criteria; keep uncertain papers for Stage 2 instead of guessing.
4. Stage 2 (full text): read the full paper and record one primary exclusion reason code (wrong population, wrong outcome, no baseline, duplicate, unavailable) for every excluded paper.
5. Output a PRISMA flow summary (identified, deduplicated, screened, full-text assessed, excluded by reason, included) and a synthesis table of included studies.
6. Flag single-reviewer bias: note borderline papers for a second check.
