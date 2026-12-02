---
name: beamer-slides
description: Make Beamer slides from a paper or report, with notes and timing.
---

# Beamer slides

1. Audience, minutes, message. About one slide per minute (poster talk 5-8, 15-minute talk 12-16).
2. Story: problem, why it matters, idea, how it works, main result, what it does not do, takeaway.
3. Title of each slide is a full finding ("Enhancement hurts ASR below 0 dB").
4. At most six lines or one figure. Remake figures with large text (min. 18 pt look).
5. Use the project's or school's theme; 16:9 (`\documentclass[aspectratio=169]{beamer}`).
6. Build up with `\pause` only where it helps. Notes with `\note{}`: what to say, not the slide again.
7. Numbers match the source; show n and spread.
8. Backup: settings, extra results, hard questions.
9. Build twice with latexmk; look at each page; no overfull, no cut text.
10. Timing plan: minutes per part, and what to skip if late.

Adapted ideas: Orchestra Research presenting-conference-talks (MIT).
