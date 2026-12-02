---
name: data-pipeline
description: Build a data pipeline that can be rerun and checked.
---

# Data pipeline

1. Source list: place, owner, rights, how often it changes.
2. Stages: raw (read-only) -> cleaned -> final. Each stage is a script: same input, same output.
3. Check on entry: columns, types, ranges, unique keys, allowed values. Bad rows go to a reject file with a reason.
4. Print rows in, out, rejected, per stage. Joins: check row count before and after, and unmatched keys.
5. Time: store UTC, keep the original zone. Text: UTF-8; numbers as text (phone, id) stay text.
6. Personal data: drop or replace names early; keep the key elsewhere; note who may see it.
7. Write to a temp file then rename, so a crash leaves no half file.
8. Version the output: date or hash, plus the code commit.
9. Test with a tiny sample file in the repo, with made-up data.

Rerun from scratch once before you say it is done; counts must match.
