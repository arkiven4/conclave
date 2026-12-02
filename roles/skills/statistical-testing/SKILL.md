---
name: statistical-testing
description: Choose and run the right test, with effect size and interval.
---

# Statistical testing

1. Independent unit: person, patient, seed, document. Several values per unit: average first, or use a mixed model.
2. Design: same items for both systems (paired) or different groups? How many groups?
3. Choose:
   - Two paired systems, score per item: paired bootstrap (`scripts/paired_bootstrap.py`: load with skill_view, save in a temp folder, run) or Wilcoxon signed-rank
   - Two independent groups: Welch t-test or Mann-Whitney, permutation when small
   - Yes/no paired: McNemar. Counts: chi-square, Fisher when small
   - Three or more: ANOVA or Friedman, then corrected pairs
   - Link: Pearson (linear, no outliers) or Spearman
4. Check assumptions with a plot; say what you saw.
5. Few seeds (under 10): use t intervals with sample standard deviation (n-1), never 1.96 with three runs. Show the single values.
6. Many comparisons: Holm correction; say how many tests were run.
7. Report: effect in real units, 95% interval, n, test, p. "No difference found" is not "equal".
8. Planned before or after seeing data? Say which.
