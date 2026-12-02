---
name: generative-modeling
description: Train and judge generative models (diffusion, flow, GAN, VAE, codec LM).
---

# Generative modeling

1. Rights: may this data train a generator? Voices and faces need consent. Not clear: stop and ask.
2. Baselines: a released model of the same kind, and reconstruction (autoencoder or vocoder) as the upper limit.
3. Sanity: overfit ten items; conditioning off or swapped must change the output.
4. Diffusion and flow: fix the schedule and prediction type; keep EMA weights; sampler and steps are part of the result; tune guidance on validation.
5. GAN: watch both losses and samples; mode collapse shows as low variety. VAE: watch KL going to zero.
6. Samples: fixed prompts and seeds at every checkpoint, saved. Never choose by hand.
7. Measure quality (FID, FAD, predicted MOS: name the model and n), condition fit (WER, similarity, CLIP score) and variety. Small n makes FID and FAD unreliable.
8. Copy check: nearest training item for a sample of outputs.
9. Human test for quality claims: blind, random order, several listeners, interval.
10. Label outputs as synthetic; watermark if released.
