package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import org.json.JSONObject

internal fun agentName(agents: List<Agent>, id: String) = if (id == "human") "you" else agents.find { it.id == id }?.name ?: id

internal fun taskColumn(state: String) = when (state) {
    "queued" -> "Queued"
    "running" -> "Running"
    "failed", "review" -> "Needs you"
    "done", "cancelled" -> "Done"
    else -> null
}

@Composable
internal fun taskData(api: Api, nav: Nav, live: Live): WorkData<List<JSONObject>> {
    val tasks = workData(nav, api, live.generation) { api.get("api/tasks").rows() }
    LaunchedEffect(live, tasks) {
        live.events.collect { (event, _) -> if (event == "agent:task") tasks.reload() }
    }
    return tasks
}

@Composable
internal fun TaskBoard(api: Api, nav: Nav, live: Live, workspaces: List<Workspace>) {
    val tasks = taskData(api, nav, live)
    val directory = workData(nav, api) { Parse.agents(api.get("api/agents")) }
    var filter by remember { mutableStateOf("") }
    WorkPage {
        Head("Task board")
        Meta("Every task in every workspace. Open one to jump to its thread in #tasks.")
        Choice("Workspace", filter, listOf("" to "All workspaces") + workspaces.map { it.caseName to it.name }) { filter = it }
        var active by remember { mutableStateOf<String?>(null) }
        WithWorkActions(nav, showFeedback = false) { action, run ->
            WorkResult(tasks) { all ->
                val list = all.filter { filter.isEmpty() || filter == it.optString("caseName") }.sortedByDescending { it.optLong("updatedAt") }
                val groups = list.groupBy { taskColumn(it.optString("state")) }
                val lanes = listOf("Queued", "Running", "Needs you", "Done")
                val lane: @Composable (String) -> Unit = { name ->
                    val entries = groups[name].orEmpty()
                    Section("$name · ${entries.size}")
                    if (entries.isEmpty()) Meta("No tasks here.")
                    entries.forEach { t -> key(t.id()) {
                        TaskCard(api, nav, t, directory.value.orEmpty(), workspaces.find { it.caseName == t.optString("caseName") },
                            tasks::reload, action, active == t.id()) { work ->
                            active = t.id()
                            run(work)
                        }
                    } }
                }
                BoxWithConstraints {
                    if (maxWidth >= 800.dp) Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        lanes.forEach { name ->
                            Column(Modifier.weight(1f).background(Web.surface2, Web.panel).padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp)) { lane(name) }
                        }
                    } else Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { lanes.forEach { lane(it) } }
                }
            }
        }
    }
}

@Composable
private fun TaskCard(api: Api, nav: Nav, t: JSONObject, agents: List<Agent>, ws: Workspace?,
                     reload: () -> Unit, state: WorkActions, active: Boolean, run: (suspend () -> Unit) -> Unit) {
    val stateName = t.optString("state")
    WorkBox {
        Strong(t.optString("title"))
        Meta(listOfNotNull(agentName(agents, t.optString("from")) + " → " + agentName(agents, t.optString("to")),
            t.str("cli"), ws?.name, ago(t.optLong("updatedAt"))).joinToString(" · "))
        (t.str("reason") ?: t.optJSONObject("result")?.str("summary"))?.let { Meta(it.take(160)) }
        if (stateName == "review") Meta("Needs lead check")
        if (active && state.busy) Meta("Updating task…")
        Actions {
            if (ws != null) WorkButton("Open thread", enabled = !state.busy) {
                run {
                    nav.push(Screen.Space(ws, "tasks", thread = api.taskThread(ws, t.id())))
                }
            }
            if (stateName == "review") {
                WorkButton("Accept", primary = true, enabled = !state.busy) {
                    run { api.post("api/tasks/${enc(t.id())}/accept"); state.status = "Task accepted."; reload() }
                }
                WorkButton("Reject", enabled = !state.busy) {
                    run { api.post("api/tasks/${enc(t.id())}/reject", json("reason" to "Needs revision")); state.status = "Task returned for revision."; reload() }
                }
            } else {
                val verb = when (stateName) {
                    "queued", "running" -> "Cancel"
                    "failed" -> "Retry"
                    else -> null
                }
                if (verb != null) WorkButton(verb, primary = verb == "Retry", enabled = !state.busy) {
                    run {
                        api.post("api/tasks/${enc(t.id())}/${verb.lowercase()}")
                        state.status = if (verb == "Retry") "Task queued again." else "Task cancelled."
                        reload()
                    }
                }
            }
        }
        if (active) WorkFeedback(state)
    }
}

private suspend fun Api.taskThread(ws: Workspace, taskId: String): String? {
    val path = "api/workspaces/${enc(ws.id)}/channels/tasks/messages?limit=200"
    var before = ""
    do {
        val page = JSONObject(get(path + before))
        val messages = page.rows("messages")
        messages.firstOrNull { it.str("taskId") == taskId }?.let { return it.id() }
        if (!page.optBoolean("more") || messages.isEmpty()) return null
        before = "&before=" + messages.first().optLong("ts")
    } while (true)
}

private data class Update(val at: Long, val text: String, val detail: String?, val screen: Screen? = null)

private suspend fun Api.activityChat(workspaces: List<Workspace>): List<Update> = buildList {
    suspend fun <T> read(block: suspend () -> List<T>): List<T> = try {
        block()
    } catch (e: CancellationException) { throw e }
    catch (e: Unauthorized) { throw e }
    catch (_: Exception) { emptyList() }

    workspaces.forEach { ws ->
        val base = "api/workspaces/${enc(ws.id)}"
        read { get("$base/replies?limit=15").rows().map(Parse::message) }.forEach { m ->
            val channel = if (m.channel.startsWith("dm-")) "" else " #${m.channel}"
            add(Update(m.ts, "${m.authorName} replied in your thread in ${ws.name}$channel", m.text,
                Screen.Space(ws, m.channel, m.id, m.thread)))
        }
        read { get("$base/meetings").rows() }.take(10).forEach { m ->
            add(Update(m.optLong("updatedAt", m.optLong("createdAt")),
                "Meeting \"${m.optString("topic")}\" ${m.optString("state")} in ${ws.name}", m.str("summary"),
                Screen.MeetingRoom(ws, m.id())))
        }
        read { Parse.channels(get("$base/channels")) }.filter { it.agentId != null }.forEach { dm ->
            read { Parse.messages(get("$base/channels/${enc(dm.id)}/messages?limit=5")) }.filter { it.authorKind != "human" }.forEach { m ->
                add(Update(m.ts, "${m.authorName} answered you in ${ws.name}", m.text, Screen.Space(ws, dm.id, m.id, m.thread)))
            }
        }
    }
}

@Composable
internal fun ActivityPage(api: Api, nav: Nav, live: Live, workspaces: List<Workspace>) {
    val approvals = workData(nav, api, poll = 5000L) {
        JSONObject(api.get("api/approvals")).rows("approvals").filter { it.optString("kind") != "idle" }
    }
    val reminders = workData(nav, api, live.generation) { api.get("api/me/reminders").rows() }
    val tasks = taskData(api, nav, live)
    val directory = workData(nav, api) { Parse.agents(api.get("api/agents")) }
    val learned = workData(nav, api, live.generation) { api.get("api/agents/learned?limit=30").rows() }
    val chat = workData(nav, api, workspaces, live.generation) { api.activityChat(workspaces) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = System.currentTimeMillis() } }
    val agents = directory.value.orEmpty()
    WorkPage {
        Head("Activity")
        Meta("Everything that needs you, from every workspace. Approvals first.")
        val size = approvals.value.orEmpty().size
        Section("Needs your approval" + if (size > 0) " · $size" else "")
        WorkResult(approvals) { items ->
            if (items.isEmpty()) Meta("Nothing waits for your approval.")
            items.forEach { a -> key(a.id()) { Approval(api, nav, a, approvals::reload) } }
        }
        WorkResult(reminders) { list ->
            if (list.isNotEmpty()) Section("Reminders")
            val ordered = list.filter { it.optLong("due") <= now }.sortedByDescending { it.optLong("due") } +
                list.filter { it.optLong("due") > now }.sortedBy { it.optLong("due") }
            ordered.forEach { r -> key(r.optString("rid")) {
                WithWorkActions(nav) { state, run ->
                    val due = r.optLong("due")
                    val ws = workspaces.find { it.id == r.optString("ws") }
                    val open = { if (ws != null) nav.push(Screen.Space(ws, r.optString("channel"), r.str("thread") ?: r.str("id"))) }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f).clickable(enabled = ws != null, onClick = open).padding(6.dp)) {
                            Strong((if (due <= now) "⏰ Reminder" else "⏰ " + dateTime(due)) + ": " + r.optJSONObject("author")?.optString("name").orEmpty())
                            Meta(r.optString("text").take(160))
                        }
                        WorkButton(if (due <= now) "Done" else "Cancel", enabled = !state.busy) {
                            run { api.delete("api/me/reminders/${enc(r.optString("rid"))}"); reminders.reload() }
                        }
                    }
                }
            } }
        }
        Section("Mentions and updates")
        val updates = tasks.value.orEmpty().map { t ->
            val verb = t.optString("state").let { if (it == "running") "is working on" else it }
            val from = t.str("from")?.let { " (from ${agentName(agents, it)})" }.orEmpty()
            Update(t.optLong("updatedAt"), "${agentName(agents, t.optString("to"))} $verb \"${t.optString("title")}\"$from",
                t.str("reason") ?: t.optJSONObject("result")?.str("summary"))
        } + learned.value.orEmpty().map { e ->
            val verb = if (e.optString("status") == "draft") "wrote a skill that waits for your OK" else "learned"
            Update(e.optLong("at"), "${agentName(agents, e.optString("agentId"))} $verb: ${e.optString("name")} v${e.optInt("version")}", e.str("blocked"))
        } + chat.value.orEmpty()
        if (updates.isEmpty() && chat.value != null) Meta("Mentions, task changes and meeting updates will appear here.")
        updates.sortedByDescending { it.at }.take(40).forEach { item ->
            Row(Modifier.fillMaxWidth().then(if (item.screen == null) Modifier else Modifier.clickable { nav.push(item.screen) })
                .padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(item.text, color = if (item.screen != null) Web.accent else Web.text)
                    item.detail?.let { Meta(it.take(200)) }
                }
                Meta(ago(item.at))
            }
            HorizontalDivider()
        }
        chat.error?.let { ErrorBanner(it) }
    }
}

@Composable
private fun Approval(api: Api, nav: Nav, a: JSONObject, reload: () -> Unit) {
    val base = "api/approvals/${enc(a.id())}"
    WorkBox {
        Strong(a.optString("sessionName"))
        val kind = when (a.optString("kind")) { "permission" -> "Permission"; "question" -> "Question"; else -> "Waiting" }
        Meta(listOfNotNull(kind, ago(a.optLong("createdAt")), a.str("cwd")).joinToString(" · "))
        val summary = listOfNotNull(a.str("toolName"), a.str("toolSummary") ?: a.str("message")).joinToString(": ")
        if (summary.isNotEmpty()) PlainExcerpt(summary)
        a.str("context")?.let { Excerpt("What the terminal shows", it) }
        WithWorkActions(nav) { state, run ->
            var pending by remember { mutableStateOf("") }
            fun answer(body: JSONObject) {
                pending = "Sending answer…"
                run { api.post("$base/answer", body); reload() }
            }
            if (state.busy) Meta(pending)
            Actions {
                val options = a.rows("options")
                if (a.optBoolean("answerInTerminal")) Meta("Answer this one in its terminal.")
                else if (options.isNotEmpty()) options.forEach { o ->
                    WorkButton(o.optString("label"), o.optInt("n") == 1, !state.busy) {
                        answer(json("action" to "option", "option" to o.optInt("n")))
                    }
                } else {
                    WorkButton("Approve", true, !state.busy) { answer(json("action" to "approve")) }
                    WorkButton("Deny", enabled = !state.busy) { answer(json("action" to "deny")) }
                }
                WorkButton("Open its terminal", enabled = !state.busy) {
                    pending = "Opening terminal…"
                    run { api.openSession(a.optString("sessionId"), nav) }
                }
                WorkButton("Dismiss", enabled = !state.busy) {
                    pending = "Dismissing…"
                    run { api.post("$base/dismiss"); reload() }
                }
            }
        }
    }
}
