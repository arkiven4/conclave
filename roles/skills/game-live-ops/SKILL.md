---
name: game-live-ops
description: Plan seasonal events, retention loops, telemetry KPIs, and safe live tuning.
---

# Game live ops

1. Tie every live event or season to one clear player goal and one measurable metric (D1/D7 retention, completion, or session length).
2. Keep tuning tables data-driven (remote config or versioned JSON) with safe min/max bounds so bad values cannot break saves.
3. Design event schedules with recovery windows; avoid back-to-back FOMO burnout.
4. Define telemetry events cleanly: event name, trigger, minimal payload, no PII.
5. Prepare rollback and kill-switch plans for every live feature or shop offer.

Adapted ideas: Claude-Code-Game-Studios (MIT).
