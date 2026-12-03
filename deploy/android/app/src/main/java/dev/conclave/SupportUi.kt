package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject

private val supportLabels = mapOf(
    "working" to "Working", "checking" to "Running the checks…", "ready" to "Checks passed",
    "failed" to "Checks failed", "applying" to "Applying…", "restarting" to "Conclave is restarting…",
    "applied" to "Applied", "undone" to "Undone", "rolled-back" to "Did not start, so it was undone",
    "discarded" to "Discarded",
)
private val supportActionable = setOf("working", "ready", "failed")
private val supportOpen = supportActionable + setOf("checking", "applying", "restarting")

@Composable
internal fun SupportScreen(api: Api, nav: Nav, focused: Boolean) {
    val data = workData(nav, api, poll = if (focused) 3000L else 0L) { JSONObject(api.get("api/support")) }
    var request by remember { mutableStateOf("") }
    BoxWithConstraints(Modifier.fillMaxSize().imePadding(), contentAlignment = Alignment.TopCenter) {
        val terminalHeight = (maxHeight - 208.dp).coerceAtLeast(260.dp)
        WorkColumn(Modifier.widthIn(max = 1100.dp).fillMaxSize()) {
            WorkPageHeading("Support", "A Claude Code session that changes Conclave itself, in a separate copy. Nothing goes live until you click Apply, and Undo takes it back.")
            WorkResult(data) { value ->
                val tickets = value.rows("tickets")
                val open = tickets.firstOrNull { it.optString("state") in supportOpen }
                val earlier = tickets.filter { it !== open }
                if (!value.optBoolean("available")) ErrorBanner(value.optString("reason"))
                else if (open != null) key(open.id()) {
                    SupportTicket(api, nav, open, terminalHeight, data::reload, focused)
                } else WorkBox {
                    WorkField("What do you need?", request, lines = 3,
                        hint = "e.g. The End button in a meeting does nothing on my tablet") { request = it.take(8000) }
                    WithWorkActions(nav) { state, run ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Text("Opens a Claude Code terminal here; keep talking to it there.", Modifier.weight(1f),
                                style = MaterialTheme.typography.bodySmall, color = Web.muted)
                            WorkButton(if (state.busy) "Starting…" else "Start Support", primary = true, enabled = request.isNotBlank() && !state.busy) {
                                run {
                                    api.post("api/support", json("text" to request))
                                    request = ""
                                    data.reload()
                                }
                            }
                        }
                    }
                }
                if (earlier.isNotEmpty()) {
                    Section("Earlier requests")
                    WorkBox {
                        earlier.forEachIndexed { index, ticket ->
                            if (index > 0) HorizontalDivider(color = Web.border)
                            key(ticket.id()) { SupportTicket(api, nav, ticket, null, data::reload) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SupportTicket(api: Api, nav: Nav, ticket: JSONObject, terminalHeight: androidx.compose.ui.unit.Dp?,
                          reload: () -> Unit, focused: Boolean = false) {
    val state = ticket.optString("state")
    val path = "api/support/${enc(ticket.id())}"
    val request = ticket.optString("request").let { if (terminalHeight == null) it.substringBefore('\n') else it }
    var confirm by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf("") }
    WithWorkActions(nav) { action, run ->
        fun act(name: String) {
            pending = when (name) {
                "check" -> "Running the checks…"
                "apply" -> "Applying…"
                "undo" -> "Undoing…"
                else -> "Discarding…"
            }
            run { api.post("$path/$name"); reload() }
        }
        if (action.busy) Meta(pending)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(request, maxLines = if (terminalHeight == null) 1 else Int.MAX_VALUE, overflow = TextOverflow.Ellipsis,
                    style = if (terminalHeight == null) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.labelLarge)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val color = when (state) {
                        "working", "checking" -> Web.working
                        "ready", "applied" -> Web.ok
                        "failed", "rolled-back" -> Web.error
                        else -> Web.surface2
                    }
                    Text(supportLabels[state] ?: state,
                        Modifier.background(color, CircleShape).padding(horizontal = 8.dp, vertical = 2.dp),
                        color = if (color == Web.surface2) Web.text else Color.White, style = MaterialTheme.typography.labelMedium)
                    if (terminalHeight == null) Meta(dateTime(ticket.optLong("updatedAt")))
                    else Meta(when {
                        state != "ready" -> "Claude Code works in a copy of Conclave; nothing is live until you apply."
                        ticket.optString("goesLive") == "reload" -> "Applies with a page reload."
                        else -> "Applying restarts Conclave; agents keep going."
                    })
                }
            }
            Actions {
                if (terminalHeight != null) {
                    WorkButton("Run checks", enabled = !action.busy && state in supportActionable) { act("check") }
                    if (state == "ready") WorkButton("Apply", primary = true, enabled = !action.busy) { act("apply") }
                }
                if (state in supportActionable) WorkButton("Discard", enabled = !action.busy) { confirm = "discard" }
                if (terminalHeight == null && state == "applied") WorkButton("Undo", enabled = !action.busy) { confirm = "undo" }
            }
        }
        confirm?.let { choice ->
            val undo = choice == "undo"
            ConfirmWork(if (undo) "Undo this change?" else "Throw this request away?", if (undo) "Undo" else "Discard",
                { confirm = null }) { act(choice) }
        }
    }
    val files = ticket.optJSONArray("files").strings()
    if (files.isNotEmpty()) Meta("Files: ${files.joinToString(", ")}")
    if (ticket.str("commit") != null) key(ticket.str("commit")) {
        var diff by remember { mutableStateOf<String?>(null) }
        WithWorkActions(nav) { action, run ->
            WorkButton(if (diff == null) "Show change" else "Hide change", enabled = !action.busy) {
                if (diff != null) diff = null else run {
                    diff = JSONObject(api.get("$path/diff")).str("diff") ?: "(no change yet)"
                }
            }
        }
        diff?.let { PlainExcerpt(it) }
    }
    ticket.str("log")?.let { Excerpt("Check log", it) }
    if (terminalHeight != null) {
        val id = ticket.str("sessionId")
        if (id == null) Meta("Starting Claude Code…")
        else {
            val availability = workData(nav, api, id, poll = if (focused) 3000L else 0L) {
                api.get("api/sessions/${enc(id)}")
                true
            }
            when {
                availability.error != null -> Meta("Session unavailable. If the work is complete, run checks. To start over, discard this request.")
                availability.value == null -> Meta("Checking session…")
                else -> {
                    Box(Modifier.fillMaxWidth().height(terminalHeight)) {
                        TerminalScreen(api, SessionInfo(id, "Support: Claude Code terminal", "", "", false, ""),
                            null, nav::signedOut, showHeader = false)
                    }
                    Meta("Type here to talk to Claude. When it is done, press Run checks, then Apply.")
                }
            }
        }
    }
}
