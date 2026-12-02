---
name: training-run
description: Run a training job safely on a local or SSH GPU, with Lightning or plain PyTorch.
---

# Training run

1. Where: the server address and folders are in PROJECT.md. Not there: ask. Never guess a host.
2. Check the machine: `nvidia-smi` (free memory, who is using it), disk space, `python -c "import torch; print(torch.cuda.is_available())"`. Do not stop other people's jobs.
3. Smoke test first: overfit one batch (loss near zero), then one short epoch on 1% (`fast_dev_run` / `limit_train_batches` in Lightning).
4. Fix and log: seed, git commit (a clean tree), config file, data version, package versions.
5. Estimate: time for 100 steps x total steps. Tell the user when it is over an hour, or over any budget they set, BEFORE starting.
6. Long jobs: run inside `tmux` or the scheduler (`sbatch`) with output to a log file. Write down the session or job id.
7. Checkpoints: save best on validation and last; test that resume works once.
8. Watch the first ten minutes: loss is finite and falling, GPU use is above half, data loading is not the bottleneck.
9. NaN: lower the learning rate, check inputs for NaN/inf, clip gradients, turn off mixed precision to locate it.
10. Report: command, commit, config, duration, final and best metric with its epoch, log path.

Never edit code under a running job. Never delete checkpoints without asking.
Adapted ideas: Hermes `pytorch-lightning` (MIT).
