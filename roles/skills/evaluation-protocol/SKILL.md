---
name: evaluation-protocol
description: Fix how a system is measured before running it: data, metric, baseline, seeds, statistics.
---

# Evaluation protocol

Write this BEFORE the result is known, and keep it in the repo:

0. Open the real data first: list the files, read the manifest or split file, count items and speakers per split. Do this also when you only judge someone else's result, and say what you found.
1. Claim to test, in one sentence.
2. Test set: name, version, size, why it was never used for choices. Tuning happens on validation only.
3. Leak check: no shared speakers, patients, documents, near-duplicates or later dates across splits. Show the counts.
4. Primary metric (one) with settings, and the secondary ones. Direction: higher or lower is better.
5. Baselines: the trivial one (majority, copy input), the strongest simple one, the previous system. Same data, same tuning effort.
6. Seeds: at least three for a claim, five or more when the difference is small. Report mean and standard deviation, and n.
7. Uncertainty: bootstrap over the independent unit (speaker, patient), paired when systems share the test items.
8. Ablation: one change at a time.
9. What result would make you drop the claim.

Report every run that followed the protocol, also the bad ones. A number without n, split and settings does not go into a table.
Adapted ideas: Orchestra Research rigor-reviewer (MIT).
