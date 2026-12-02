---
name: experiment-design
description: Plan runs that isolate one cause within a compute budget.
---

# Experiment design

1. Question and the decision it informs.
2. Factors: what changes (one per comparison), what stays fixed, what varies by chance (seed, fold).
3. Baselines with the same data, budget and tuning trials as ours.
4. Table: run id, change, seeds, expected time, "if better then..., if not then...". Delete rows that change no decision.
5. Order: sanity run, baseline, the main comparison, then ablations.
6. Size: from a pilot's spread, how many units or seeds detect the smallest difference you care about? Not reachable: say so before running.
7. Tuning: search space, trials, on validation; the same for all. Test is touched once.
8. Stop rules: diverged, no gain after k runs, budget used.
9. People in the study: random order, balance, blind, consent and ethics first.
10. Cost: GPU hours and wall time; ask before big spending.

Write results into the same table, also the failed ones.
