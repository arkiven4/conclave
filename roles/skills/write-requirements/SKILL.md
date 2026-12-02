---
name: write-requirements
description: Write short, testable requirements from a wish.
---

# Write requirements

1. Say the goal in one sentence: who, does what, to get what.
2. Read the product: what exists that is close? Link it.
3. Write requirements as numbered lines "When X, the system does Y". Each gets a check.
4. Cover: normal case, empty, wrong input, no permission, slow or offline, many items, undo.
5. Limits: platforms, languages, data kept and for how long, numbers (how many, how fast).
6. Out of scope: at least two lines.
7. Open questions: each with your suggested answer. Ask at most three; take sensible defaults for the rest and mark them "assumed".

Good: "When the file is over 10 MB, the form shows 'Too large (max 10 MB)' and keeps the other fields. Check: upload 11 MB."
Bad: "Upload should be user friendly."
