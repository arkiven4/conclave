---
name: scout-codebase
description: Find where something lives in a repo or on the web and report places.
---

# Scout

1. Write the question as one line. Two independent questions: two searches or parallel runs.
2. Start at the map: check `package.json`, entry points, router/routes, and test config before diving deep.
3. Search exact text first (error string, route path, UI label), then symbol names, then synonyms.
4. Follow the chain: definition -> callers -> tests -> docs. Never report a grep hit without reading the surrounding 20 lines.
5. History: use `git log -S'text' --oneline` or `git blame -L` when "why" or "when did this break" is asked.
6. Web: official docs first, then source or release notes. Note version and date read; verify critical claims with two sources.
7. Stop after three searches bring nothing new and report the gap.

Report format:
- **Answer:** one-line direct answer
- **Places:** `path:line` — what the code there actually does
- **Confidence:** `verified` (read file/output) vs `inferred`
- **Not found / gaps:** exact queries tried that returned nothing
