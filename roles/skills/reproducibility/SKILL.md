---
name: reproducibility
description: Make a result repeatable from a fresh clone.
---

# Reproducibility

1. Fresh clone into a new folder, new environment, only the written steps. Note each place you had to guess.
2. Environment: lock file with versions, Python, CUDA and driver noted. A container if the system matters.
3. Data: how to get it, hash, licence. Private data: a tiny made-up sample that runs through.
4. One command per result: `make table2` or a script with a config. Output goes to a file, the table is built from it.
5. Seeds: Python, NumPy, torch, data loader workers. Full determinism costs speed; say if it is on. Expect small differences across GPUs.
6. Record: commit, config, seed, data hash, hardware, time.
7. Repeat the main result. Report theirs, ours, difference, allowed range.
8. README: install, data, train, evaluate, expected numbers and time.
9. Clean tree check: nothing needed is untracked; no absolute paths, no keys.

A gap: list what differs and test the most likely one first.
