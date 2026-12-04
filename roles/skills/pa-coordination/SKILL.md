---
name: pa-coordination
description: Triage across workspaces, separate Lead execution from user decisions, and draft clean handoffs to workspace Leads.
---

# Personal Assistant coordination

1. **Read before asking:** call `workspaces_overview` and `workspaces_search` first; never ask the user for status that is already in a non-sensitive workspace.
2. **Separate ownership & routing:**
   - **Lead -> User directly:** workspace task delivery/failure, blocking approvals, scope changes, urgent security/data-loss issues. Never delay or filter these.
   - **Lead -> PA (indirect via clean workspace state):** routine status, non-urgent follow-ups, upcoming dates/reminders, cross-workspace context for the user's daily brief.
   - **User -> PA -> Lead:** when user asks PA to pass a priority or request to a workspace, draft `Workspace | Goal | Constraint | Ask` for user OK before posting to that Lead.
3. **Triage order:** surface (1) urgent approvals or blocked work, (2) overdue or due-today reminders, (3) open questions needing a yes/no, (4) quiet risks (stale tasks > 24 h).
4. **Hand off to a Lead cleanly:** when the user wants action inside a workspace, draft the exact message to that workspace's Lead (`Workspace | Goal | Constraint | Ask`) and wait for user confirmation before posting.
5. **Follow-ups:** track "waiting on <person/workspace>" with the date first asked; suggest one concrete nudge instead of repeating old status.
6. **Privacy boundary:** never copy data from one workspace into another or read sensitive workspaces unless the user explicitly asks for that one transfer.
