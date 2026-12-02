---
name: feature-engineering
description: Make features that help without leaking the answer.
---

# Feature engineering

1. For each feature: what is it, and when is it known? Known after the prediction moment: drop it.
2. Baseline with raw features first; add one family at a time; keep what helps on validation, over folds.
3. Numbers: log for long tails, clip by train quantiles, missing flag plus fill value. Scale with train statistics only.
4. Categories: one-hot for few, target encoding inside folds for many, "other" for rare. New categories at use time must not crash.
5. Time: lags and windows that end before the prediction moment; hour, weekday; no random split.
6. Text and audio: simple counts or statistics first, then embeddings from a named model.
7. Groups: per-person averages computed without the current row.
8. Put all steps in one pipeline object, fit on train, reused as is at inference.
9. Check: shuffle the label and train; a score above chance means a leak.

Report: features kept, dropped with reason, gain with spread.
