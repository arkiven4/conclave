---
name: foundation-models
description: Choose, adapt and compare pretrained models (zero-shot, probe, LoRA, full).
---

# Foundation models

1. Read the model card now: id, revision, licence, training data, input format, size. Copy the link.
2. Ladder, stop at the first that is enough: zero-shot or prompt; few-shot; frozen features + linear; LoRA or adapters; full fine-tune.
3. Memory: parameters x bytes (fp16 2, 8-bit 1, 4-bit 0.5) plus activations. Check with a real batch.
4. Input: use the model's own processor or chat template. Wrong template or sample rate is the top cause of bad results.
5. LoRA: target the attention layers the library lists for this model; r 8-16, alpha 16-32, dropout 0.05; print trainable parameters; save the adapter and the base revision.
6. Which layer? Probe several; the last is often not best for speech.
7. Contamination: could the test set be in training data? Say what is known; add a fresh test if you can.
8. Language models: fixed prompt, temperature 0 for scoring, several wordings, count refusals and unreadable answers as failures.
9. Compare with a small model trained on the same data.

Adapted ideas: Hermes `peft`, Orchestra Research fine-tuning skills (MIT).
