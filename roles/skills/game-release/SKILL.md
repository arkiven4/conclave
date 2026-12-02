---
name: game-release
description: Build, check and release a game on stores.
---

# Game release

1. Version, tag, clean tree; engine and template versions pinned.
2. One command per platform: Godot `--headless --export-release "<preset>" <file>`; Unity batch mode with a build method. Save the log.
3. Signing keys outside the repo; from the CI store.
4. Smoke test on a clean machine: start, new game, save, quit, load, settings, gamepad, windowed, no network.
5. Saves from the last version load.
6. Store page (Steam, itch.io, Google Play, App Store): read the current rules on the official site; note the date. Age rating, privacy text, content notes, AI disclosure, sizes of pictures.
7. Licences: engine notices, fonts, sounds, plugins; credits screen.
8. Crash logs and a way to reach us.
9. Roll out: closed test, small share, all. Way back: previous build ready.
10. The user presses publish. Report: files with hash, checks, what was not tested.
