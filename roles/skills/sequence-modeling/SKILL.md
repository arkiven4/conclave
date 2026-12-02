---
name: sequence-modeling
description: Build sequence models with correct tokens, masks and decoding.
---

# Sequence modeling

1. Fix units: tokenizer (fit on train only) or frames (rate, window). Print the length histogram; choose the maximum with the share you cut.
2. Baseline: n-gram, linear or simple recurrent model, or a small pretrained one.
3. Masks: padding must not enter attention, loss, pooling or norm. Test: adding padding must not change the output.
4. Causal models: changing a future token must not change past outputs. Test it.
5. Teacher forcing shift: input and target differ by one. Check one example by eye.
6. Batch by length. Loss per real token, not per padded position.
7. CTC: input frames must be at least the target length (plus repeats). Filter and count what breaks this.
8. Decoding: start greedy; then beam with length penalty tuned on validation. Report the settings.
9. Check: ten examples reach near zero loss; longer than training length; empty and one-token input.

Errors by length and by type (missing, added, changed, repeated).
