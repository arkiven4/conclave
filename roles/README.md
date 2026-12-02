# Role packs

Starter knowledge for agents. Giving an agent a role copies its SOUL and skills into that agent; nothing already
there is replaced. Loader: `src/agents/roles.ts`. Guard: `test/roles.test.ts`.

- `<id>.md`: one role. Frontmatter = the role card (`does`, `needs`, `produces`, `done`, `hands_off`, `fallback`,
  `skills`; role ids and skill names separated by commas). Body = the SOUL: stance, voice, avoid. No project facts,
  no commands, no "world-class expert".
- `skills/<name>/SKILL.md`: one skill, numbered steps, under 4,000 characters, shared between roles. Optional
  `scripts/*.py|sh` and `references/*.md`.

A role is a way of working. A framework or topic (React, Godot, TTS) is a skill. Write in English, keep it short
enough for a small model, and leave project facts to PROJECT.md.

Skills marked "Adapted" take ideas from Hermes Agent, Orchestra Research AI-Research-SKILLs and
Claude-Code-Game-Studios (all MIT, see `THIRD_PARTY_NOTICES.md`). The text here is our own.
