---
name: speech-toolkits
description: Work with ESPnet, SpeechBrain, NeMo or Hugging Face speech models without breaking the recipe.
---

# Speech toolkits

1. Use the toolkit the project already uses. Read its version first; recipes change between versions, so read the installed code and docs, not memory.
2. Start from the nearest existing recipe and run it UNCHANGED on a tiny subset. Only then change one thing.

**ESPnet:** recipes in `egs2/<corpus>/<task>/`; `run.sh` has stages (`--stage`, `--stop_stage`). Stages 1-5 prepare data; a wrong `data/*/wav.scp`, `utt2spk` or unsorted file breaks later ones. Run its data check script. Config is YAML in `conf/`.
**SpeechBrain:** a recipe is `train.py` + `hparams/*.yaml` (HyperPyYAML) with a `Brain` class. Data from CSV or JSON manifests. Override on the command line; do not edit library files.
**NeMo:** Hydra YAML + JSONL manifests (`audio_filepath`, `duration`, `text`). Match the sample rate and tokenizer of the pretrained model.
**Hugging Face:** load with the matching processor; check `sampling_rate` before every call; pad with an attention mask; freeze the feature encoder first when data is small.

Checks: loss goes to near zero on ten utterances; the decode of one training file is right; sample rate equals the model's; number of kept utterances equals what you expect (filters by length drop files silently).
Out of memory: shorter maximum length, sort or bucket by length, smaller batch with accumulation, mixed precision, in that order.
