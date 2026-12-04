---
name: game-asset-audit
description: Audit game assets for naming, scale, poly/texture budgets, compression, and unused bloat.
---

# Game asset audit

1. Check naming conventions and folder structure against the project standard (`T_`, `M_`, `SM_`, or engine convention).
2. Verify 3D scale, pivot placement, LODs, and collision meshes; flag missing LODs or raw high-poly colliders.
3. Check texture dimensions (power-of-two where needed), compression format, mipmaps, and max resolution per asset class.
4. Check audio sample rate, channels (mono for 3D SFX, stereo for music), and loop points.
5. Find orphan/unreferenced assets and oversized files inflating build size.

Adapted ideas: Claude-Code-Game-Studios (MIT).
