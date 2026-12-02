---
name: debug
description: Find the root cause of a bug before fixing it. Use for any failing test, crash or wrong result.
---

# Debug

No fix before the cause is known.

1. **Read** the whole error: type, message, first line of your own code in the trace.
2. **Reproduce** with one command that goes red for exactly this symptom. No repro: build one; that is the work.
3. **Compare:** what changed (`git log`, `git diff`)? Where does a similar thing work?
4. **One guess at a time:** "I think X because Y". Test it with the smallest probe (a print, a breakpoint, one input). Wrong: undo the probe, next guess.
5. **Trace back** from the bad value to the place it was made. Fix there, and check every caller of that function.
6. **Regression test:** red before the fix, green after.
7. Run the wider tests. Remove the probes.

Three failed guesses: stop, write what you know, ask for a second pair of eyes.
Good: "`total` is NaN because `price` is a string from CSV (line 12); parse at load, test added."
Bad: "Wrapped it in try/except, the error is gone."

Adapted from Hermes Agent `systematic-debugging` (MIT).
