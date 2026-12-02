---
name: latex-build
description: Build and repair LaTeX on Overleaf or a local machine.
---

# LaTeX build

1. Use the venue's template as it is: do not change margins, fonts or spacing.
2. Build: `latexmk -pdf main.tex` (or the engine the template asks for; XeLaTeX for system fonts). Overleaf: same main file, set the compiler in the menu; you cannot see it, so ask the user for the log.
3. Errors: fix the FIRST one in the log; later ones often follow from it.
4. Warnings to clear: undefined references or citations, overfull boxes over 5 pt, missing fonts, duplicate labels.
5. Figures: PDF vector; width `\columnwidth`; label after caption. Tables: booktabs, no vertical lines.
6. Bibliography: `bibtex` or `biber` as the template says. Page limit with or without references: read the rules.
7. Blind: no names, thanks, repository links or file metadata (`pdfinfo`).
8. Check fonts embedded (`pdffonts`), paper size, page count.

Keep a clean zip: sources, figures, .bbl; no build files.
