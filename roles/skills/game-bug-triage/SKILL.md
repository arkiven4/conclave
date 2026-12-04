---
name: game-bug-triage
description: Triage game bugs by severity, repro rate, player impact, and release milestone.
---

# Game bug triage

1. Verify each bug has exact repro steps, expected vs actual behavior, build/commit, platform, and logs/screenshots.
2. Classify severity: P0 crash/data-loss/progression-blocker, P1 broken core feature, P2 visual/audio glitch or minor issue, P3 polish.
3. Tag repro frequency: always, intermittent, rare, or hardware-specific.
4. Assign to the right owner (gameplay, UI, engine, art, audio) or mark "needs info" if unreproducible.
5. Defer non-blocking P2/P3 bugs out of milestone Crunch unless they hurt the vertical slice or demo.

Adapted ideas: Claude-Code-Game-Studios (MIT).
