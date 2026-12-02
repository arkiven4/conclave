---
name: audio-preprocessing
description: Check and prepare speech data: sample rate, channel, level, silence, splits, manifests.
---

# Audio preprocessing

1. Look before processing. Run `scripts/audio_check.py <folder>` (load it with skill_view, save it in a temp folder, run with python3; WAV PCM only, others via `ffprobe`/`soxi`). Note sample rates, channels, durations, clipping, silence.
2. Listen to or plot at least five files: shortest, longest, loudest, quietest, random.
3. One sample rate for everything the model sees. Resample with a proper filter (sox, librosa, torchaudio), never by dropping samples. Upsampling adds no information: say so.
4. Mono: decide average or one channel, and write it down. Two microphones averaged can cancel.
5. Level: normalize per file only if the task allows it (not when loudness is the label).
6. Silence: trim with a margin (about 100 ms); never trim inside pathological or disordered speech, where pauses carry meaning.
7. Splits: by SPEAKER (and by session or recording device when it applies). Check the overlap is zero and print the counts.
8. Manifest per split: path, duration, speaker, text or label. Never store absolute paths in the repo.
9. Keep raw data untouched; write processed files elsewhere with the settings used.

Patient or child speech: stop if consent and ethics are not clear; ask the user.
