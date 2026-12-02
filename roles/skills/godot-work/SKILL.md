---
name: godot-work
description: Work in a Godot project safely.
---

# Godot

1. Read `project.godot` for the version and features; Godot 3 and 4 differ a lot. Read docs for THAT version.
2. Run headless: `godot --headless --path . --import` first, then `--quit` or the test command. Look for parse errors. No Godot installed: say "not run".
3. Scenes (.tscn) are text, but ids and paths must match: small edits only, then open or import to check. Never invent uids. Keep .import and .uid files with their asset.
4. Nodes: small scenes, signals up, calls down. `@export` for tuning, Resources (.tres) for data. Typed GDScript.
5. `_physics_process` for movement and physics, `_process` for visuals; multiply by delta where it is a rate (`move_and_slide` already does for velocity).
6. `queue_free()` rather than `free()`; check `is_instance_valid` after waiting. `await` can come back after the node is gone.
7. Autoload only for what is really global.
8. 3D: layers and masks named; NavigationRegion baked; collision shapes simple.
9. Tests: GUT or gdUnit4 if the project has it; else a small test scene.
10. Report: version, scenes and scripts changed, what you ran, what must be looked at in the editor.
