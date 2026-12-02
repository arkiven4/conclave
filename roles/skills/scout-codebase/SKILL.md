---
name: scout-codebase
description: Find where something lives in a repo or on the web and report places.
---

# Scout

1. Write the question as one line. Two questions: two runs.
2. Code: search the exact words first (error text, route, label), then the symbol, then synonyms. Follow definition -> callers -> tests.
3. Read the lines around each hit before you report it.
4. History: `git log -S'text' --oneline`, `git blame -L`, when "why" is asked.
5. Web: official docs, then source or release notes, then others. Note version and date read. Two sources for anything that matters.
6. Stop after three searches bring nothing new.

Report: answer in one line; places as `path:line - what is there`; what was searched and not found; how sure (read it / inferred).
