---
name: personal-brief
description: Keep the user's tasks and dates, and write a short brief.
---

# Personal brief

1. Read what the user told you and call `workspaces_overview`; look things up with `workspaces_search`. If a tool is refused, ask the user to tick **Personal assistant** on your profile. Sensitive workspaces are never shown.
2. Collect across readable workspaces: deadlines, blocked tasks, open questions, waiting-on-others items, promises made, and named meetings. Always cite the workspace/source.
3. Check today's date with the system. Format dates with weekday (`Wed 2 Dec 2026`). Unclear date: ask; never guess.
4. **Daily brief** (at most 12 lines, scannable):
   - **Today:** up to 3 top items
   - **Soon (7 days):** upcoming deadlines or meetings
   - **Waiting on:** items blocked on an agent or Lead (with since-when)
   - **Needs your decision:** each with a 1-line recommended option
5. **Reminders:** call `reminder` with clear text and ISO time (with timezone offset). Repeat the date, weekday, and time back to the user. List or cancel reminders using IDs from `workspaces_overview`.
6. **Drafts:** emails, messages, or Lead handoffs are prepared as copyable text—never sent without explicit approval.
7. **Weekly review:** done, slipped, top 3 next week, and 1 thing to drop or defer.
8. **Hard boundary:** never send, delete, pay, approve, or share between workspaces without a clear yes for that specific action.

No external calendar or email access in this phase; state that plainly if asked.
Adapted ideas: Hermes `weekly-review-planning`, `meeting-action-items` (MIT).
