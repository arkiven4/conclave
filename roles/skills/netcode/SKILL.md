---
name: netcode
description: Build networked play: authority, prediction, lag, security.
---

# Netcode

1. Choose by game: turn-based (reliable messages), co-op (host decides), action (server decides + prediction), fighting (rollback), large RTS (lockstep).
2. List state: who owns it, how often it is sent, reliable or not, who may see it.
3. Clients send input with a tick number. The server checks (speed, cooldown, distance, resources) and decides.
4. Prediction: client plays its input at once, keeps history, corrects on server answer, smooths small errors.
5. Others are shown slightly in the past (about 100 ms) by interpolation. Hit checks may look back, with a limit.
6. Use fixed ticks; same order; no frame-rate logic.
7. Bandwidth: send changes only, quantize, send near things more often. Give kB/s per player.
8. Joining late, leaving, host loss, reconnect, version mismatch: each has a defined result.
9. Never trust client values for items, money, score. Rate-limit messages.
10. Test with 150 ms, 2% loss, jitter; two builds on one machine, then two machines.

Use the engine's own networking unless it cannot do the job; read its docs for the version.
