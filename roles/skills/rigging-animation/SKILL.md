---
name: rigging-animation
description: Build rigs and animations that respond in play.
---

# Rigging and animation

1. Moves list from design: name, loop or not, frames, when the player can act again, events.
2. Rig: shared skeleton and names; root bone at the ground; no scale; up to 4 weights per vertex; limits for engine (bones).
3. Player actions: contact within 0.1 s; enemies: telegraph longer (0.4 s or more).
4. Poses first, in silhouette; then timing; then in-betweens.
5. Loops: first and last frame fit; feet do not slide (speed matches).
6. Root motion or in place: one rule for the project, written down.
7. Blends: run-walk by speed; upper-body layer for attack; transitions under 0.15 s for player moves.
8. Events: hit on, hit off, footstep, sound, effect, cancel window, with frame numbers.
9. Export: frame rate, names, only needed keys; check in the engine at game speed, not in the art tool.

2D: the same rules by frame count; pivots fixed.
