---
name: game-localization
description: Externalize game text, handle pluralization and layout expansion, and run l10n QA.
---

# Game localization

1. Never hardcode player-facing strings in scripts, scenes, or UI; use stable string keys (`ui.menu.start`).
2. Add translator context notes for short labels, ambiguous verbs, and character voice.
3. Use proper plural rules and ICU/format placeholders (`{count}`, `{name}`), never string concatenation.
4. Budget 30-40% UI width expansion for German/French/Russian and test CJK font fallbacks + line wrapping.
5. Keep dates, numbers, keybinds, and platform button glyphs locale- and device-aware.
6. Run a pseudo-localization pass (accented/expanded strings) to catch clipped text and missed keys before shipping.

Adapted ideas: Claude-Code-Game-Studios (MIT).
