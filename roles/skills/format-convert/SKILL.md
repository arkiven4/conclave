---
name: format-convert
description: Convert manuscripts cleanly between Markdown, LaTeX, BibTeX, and target venue templates.
---

# Format convert

1. Back up or diff-check the source manuscript before converting formats or swapping templates.
2. Convert prose and math cleanly (e.g. Pandoc or structured pass), preserving equation labels, figure refs, and table captions.
3. Normalize citations to clean BibTeX keys (`firstauthorYearKeyword`), protect title capitalization with `{...}`, and drop unused entries.
4. Apply the official venue style/class (`.cls`, `.bst`, margin/font rules) without overriding required template spacing.
5. Compile the output (`latex-build`) and inspect the rendered PDF for broken refs (`??`), overfull boxes, clipped tables, and page-limit compliance.
