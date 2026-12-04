---
name: game-perf-profile
description: Profile frame time, memory, draw calls, and GC spikes against target hardware budgets.
---

# Game performance profile

1. Set explicit budgets first: target FPS (e.g. 60 fps = 16.6 ms, 30 fps = 33.3 ms), memory cap, and min-spec hardware.
2. Measure before changing code: capture CPU, GPU, and memory profiles in a representative heavy scene.
3. Check the big hitters: per-frame allocations/GC spikes, unbatched draw calls, overdraw, expensive physics queries, and uncached lookups in `Update`/`_process`.
4. Fix the worst bottleneck first, then re-profile to verify real ms saved.
5. Guard against regressions with repeatable benchmark scenes or frame-time checks.

Adapted ideas: Claude-Code-Game-Studios (MIT).
