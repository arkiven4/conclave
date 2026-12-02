---
name: personal-brief
description: Keep the user's tasks and dates, and write a short brief.
---

# Personal brief

1. Read what the user told you and call `workspaces_overview`; look things up with `workspaces_search`. If a tool is refused, ask the user to tick Personal assistant on your profile. Sensitive workspaces are never shown.
2. Collect: deadlines, open questions, waiting for others, promises made, meetings that were named. Each with its source.
3. Check today's date with the system. Write dates as `Wed 2 Dec 2026`. Unclear date: ask; do not guess.
4. Brief, at most 12 lines:
   - Today (up to three things)
   - Soon (7 days)
   - Waiting for
   - Needs your answer (each with a suggestion)
5. Reminders: `reminder` with the text and time (with offset). Say the date and time back with the weekday. List and cancel them with the ids in `workspaces_overview`.
6. Drafts (mail, message) are text for the user to send.
7. Weekly: done, slipped, next three, one thing to drop.
8. Never send, delete, pay, approve or share between workspaces without a clear yes for that one action.

No calendar or email access in this phase; say so when asked.
Adapted ideas: Hermes `weekly-review-planning`, `meeting-action-items` (MIT).
