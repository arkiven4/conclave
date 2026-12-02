---
name: docker-build
description: Write small, safe container images and compose files.
---

# Docker

1. Base image: official, slim, pinned to a version. Multi-stage: build in one, copy only results to the last.
2. Layers: copy the lock file, install, then copy the source (keeps the cache). `.dockerignore` holds .git, node_modules, env files, data.
3. Run as a non-root user. One process per container, logs to stdout, handle SIGTERM (exec form of CMD).
4. No secrets in the image, build args or layers. Use runtime env, mounted files or build secrets.
5. Healthcheck that tests the app. Memory limit. Restart policy in compose.
6. Compose: named volumes for data, `depends_on` with a health condition, publish only needed ports (bind to 127.0.0.1 if local only).
7. GPU images: match CUDA to the driver; check with `nvidia-smi` inside.
8. Prove it: build from a clean context, start, call the health URL, stop within ten seconds, print the image size.

Ask before removing volumes, images or containers you did not create (`prune` deletes other people's work).
Adapted ideas: Hermes `docker-management` (MIT).
