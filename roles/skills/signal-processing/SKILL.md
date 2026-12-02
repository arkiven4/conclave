---
name: signal-processing
description: Filter, transform and extract features with correct settings and tests.
---

# Signal processing

1. Write: sample rate, units, length, expected band, noise, real time or offline.
2. Plot time, spectrum and spectrogram, with axes and units. Remove DC if it matters.
3. Anti-alias before lowering the rate. Highest usable frequency is half the rate.
4. Window: length sets frequency resolution (rate / N), hop sets time resolution. Speech: 20-30 ms window, 10 ms hop, Hann.
5. Filters: say type, order, cutoffs. Offline: zero phase (`sosfiltfilt`), real time: `sosfilt` and state the delay. Use second-order sections.
6. Features: name every setting (n_fft, hop, mels, fmin, fmax, log, normalization). Compute normalization on train only.
7. F0: name the method and range per speaker; voiced/unvoiced errors dominate in disordered speech.
8. Test on known signals: sine (right bin), impulse (right delay), white noise (flat), silence (no NaN).
9. Reconstruction: analysis then synthesis returns the input within a stated error.

Compare with a trusted library on the same input.
