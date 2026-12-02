---
name: experiment-tracking
description: Record runs with W&B, MLflow, TensorBoard or plain files.
---

# Experiment tracking

Use what the project already uses. Nothing there: plain files are enough.

1. Every run has: id, git commit, config file, data version, seed, command, host, start, end, status.
2. Log curves (loss, learning rate, validation metric), final metrics, and the path to checkpoints.
3. Name runs by what changes: `lr3e-4_aug-specaug_seed1`, not `test2`.
4. Failed and stopped runs stay, with the reason.

**W&B:** `wandb.init(project, config, tags)`; offline mode when there is no network. **MLflow:** set tracking URI and experiment, log params, metrics, artifacts. **TensorBoard:** one folder per run; write the config as text. **Plain:** `runs/<id>/config.yaml`, `metrics.csv`, `notes.md`.

Privacy: no patient data, names or audio to a hosted service without the user's yes. Keys come from the environment, never in code.
Summary after a batch of runs: table of config differences against the metric, with n and spread, plus what you learned in three lines.
Adapted ideas: Hermes `weights-and-biases`, Orchestra Research mlflow and tensorboard skills (MIT).
