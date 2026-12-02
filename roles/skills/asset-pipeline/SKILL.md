---
name: asset-pipeline
description: Prepare 2D and 3D assets so they import cleanly.
---

# Asset pipeline

1. Project rules first: folders, names (`chr_knight_idle_01`), units, formats. None: propose and write them down.
2. **2D:** one pixel density; power of two or atlas; padding 2 px; pivot the same in all frames; filter off for pixel art; 9-slice for panels; source kept outside the build.
3. **3D:** metres, up and forward axis of the engine (Godot: Y up, -Z forward; Unity: Y up, +Z forward); apply transforms; pivot at the base; triangle budget; no n-gons or flipped normals; second UV if light is baked; names for collision and LOD.
4. Materials: PBR maps (colour sRGB, others linear); check normal map direction (OpenGL for Godot and Unity, DirectX elsewhere); pack roughness, metal, AO as the engine wants.
5. Format: glTF or FBX by project rule; one file per asset; animations named.
6. Textures: size by screen use; compressed per platform.
7. Collision: simple shapes, separate from the view mesh.
8. Import preset saved in the project; check warnings; put it in a test scene beside a 1.8 m figure.
9. Rights: source, author, licence in a list.
