---
name: restoration-modeling
description: Build and judge enhancement, separation and other restoration models.
---

# Restoration and separation

1. Define the damage: noise, reverb, overlap, clipping, codec, low resolution. Real examples first.
2. Simulate: noise and rooms split so test noise, rooms and speakers are unseen. Log SNR ranges. Mix at the right level; avoid clipping.
3. Baselines: do nothing, a classic method (spectral subtraction, Wiener, WPE, bicubic), and one released model.
4. Targets and loss: waveform (SI-SDR), spectrum (magnitude and phase), or mask. For separation use permutation invariant training.
5. Delay: is it real time? Then no future frames; state the look-ahead.
6. Measure per condition (each SNR, each noise), with the input score beside it. Real data without a reference: listening test, or a named no-reference score, or the downstream task.
7. Artefacts: look and listen for musical noise, cut consonants, speech removed in silence. Check that clean input stays clean.
8. Downstream: does WER or classification really improve? Enhancement often hurts recognition.

Report table: condition, input, baseline, ours, n.
