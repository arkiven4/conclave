---
name: speech-metrics
description: Pick and report speech metrics correctly: WER, CER, EER, PESQ, STOI, SI-SDR, MOS.
---

# Speech metrics

Choose by task, and always write the settings next to the number.

- **ASR:** WER = (S+D+I)/N, can pass 100%. Same text normalization for reference and output (case, punctuation, numbers); publish the rule. CER for languages without clear word borders. Corpus level, not the mean of sentence WERs.
- **Speaker verification:** EER, and minDCF with its priors. Same trial list for every system.
- **Enhancement and separation:** SI-SDR (dB; improvement against the noisy input), PESQ (narrow-band 8 kHz or wide-band 16 kHz, state which), STOI or ESTOI. Never compare PESQ-NB with PESQ-WB.
- **TTS and voice conversion:** MOS from listeners (number of listeners, samples, scale, 95% CI); predicted MOS (UTMOS and others) is a proxy, name the model. Add intelligibility (WER of a fixed ASR) and speaker similarity (cosine of a named encoder).
- **Classification (emotion, pathology, events):** macro F1 or balanced accuracy when classes are uneven; AUC for detection; per-class table. Per speaker, when one speaker gives many clips.

First, when the task has files: open the manifest and count files and speakers per split.
Rules: speaker-independent test set; same test set for all systems; confidence interval by bootstrap over speakers, not clips; listen to the best and worst five.
Bad: "PESQ improved to 3.1". Good: "PESQ-WB 3.1 (noisy 2.0), 16 kHz, 824 files, VoiceBank-DEMAND test".
Compute values by running code. Never recall a baseline number from memory: cite the paper or rerun it.
