---
name: dataset-audit
description: Check a dataset before training: counts, labels, leaks, rights.
---

# Dataset audit

1. Where from, version, licence, consent. May it be used for this, and may results be published?
2. Count: files, labels, people, sources, per split. Compare with the official numbers.
3. Open at least ten items by hand, with labels. Note wrong ones; estimate the rate.
4. Duplicates: exact (hash) and near (same name, length, embedding). Across splits is a leak.
5. Group leak: same speaker, patient, video, document or site in two splits. Print overlap counts.
6. Shortcut: can a model guess the label from length, loudness, device, background, file name? Train a tiny model on only those and see.
7. Balance: classes, gender, age, device, as far as labels allow. Small groups: say the number.
8. Missing and odd values: list, with counts.
9. Write a data card: facts above, known problems, what it must not be used for.

Do not fix data in place. Write a list of exclusions with reasons.
