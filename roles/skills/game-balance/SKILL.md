---
name: game-balance
description: Set and check numbers: economy, difficulty, progression.
---

# Game balance

1. What choice should each number support? Who is the player here (new, mid, late)?
2. Put numbers in one table (data file). Mark fixed ones and tunable ones.
3. Simple model: time to win, time to lose, income per minute, cost of the next thing. Show it for early, mid, late.
4. Look for: one best choice, useless choice, runaway growth, dead end, waiting without choice.
5. Economy: list every source and sink; run 60 minutes in a small script with fixed seed.
6. Change one number at a time, big first (double or half), then smaller.
7. Random: bad luck limits; show odds if the platform's rules ask for it.
8. Check by play data: use rate, win rate, time. Small n: say so.

Report: value before, after, why, expected effect, how to check.
