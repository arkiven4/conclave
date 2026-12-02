---
name: shader-work
description: Write and check shaders and effects within budget.
---

# Shaders and VFX

1. Read the pipeline (Godot Forward+/Mobile/Compatibility; Unity Built-in/URP/HDRP). Code for one does not run in another.
2. Reference picture and what it tells the player.
3. Start from an existing shader in the project. Named settings with ranges and defaults.
4. Cost: texture reads, overdraw (transparent layers), pixel work on full screen, variants. Move work to the vertex stage where it does not show.
5. Avoid: branches on varying values, discard on mobile, high precision where half is enough.
6. Particles: cap count, size on screen, lifetime; fewer and bigger or a flipbook.
7. Test: day and night light, near and far, behind transparent, with fog, colour-blind view.
8. Fallback for low quality: what is dropped first.
9. Measure with the engine's profiler or RenderDoc on the target: ms before and after.

Report numbers with device. Not measured: say so.
