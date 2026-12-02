---
name: game-ai-behaviour
description: Build readable NPC behaviour.
---

# NPC behaviour

1. Describe in play terms: what should the player notice, and how can they answer it?
2. Senses: see (range, angle, blocked), hear, remember for n seconds. It knows nothing else.
3. Structure: up to six states use a state machine; more, or many conditions, use a behaviour tree; many wishes at once use utility scores.
4. Table: state, enter when, does, leave when, shown to the player by (animation, sound).
5. Telegraph every attack; reaction time is data (0.3 s or more).
6. Movement: engine navigation; stuck check (no progress for 2 s: new path, then give up); avoid crowding; a token system limits attackers.
7. Cost: think 5-10 times a second, spread over frames, less when far away.
8. Debug draw: state, target, path, senses.
9. Test scene: corner, narrow door, ledge, two at once, player gone, target dies.

Report: fights watched, stuck count, ms per frame with n agents.
