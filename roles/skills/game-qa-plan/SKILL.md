---
name: game-qa-plan
description: Build a structured QA test plan covering core loops, save/load, edge cases, and target platforms.
---

# Game QA plan

1. List test areas: core loop, menus/settings, save/load & cloud sync, audio/video options, input switching (KB+M <-> controller).
2. Add destructive edge cases: alt-tab/suspend, disconnect mid-match, full disk/corrupt save, rapid pause/unpause, resolution changes.
3. Define smoke check (10 min critical path) vs full regression pass before release.
4. Track platform matrix (OS, GPU tier, controller types, Steam Deck / mobile if targeted).
5. Define ship/no-ship gate: zero P0 blockers, verified save migration, and target FPS met.

Adapted ideas: Claude-Code-Game-Studios (MIT).
