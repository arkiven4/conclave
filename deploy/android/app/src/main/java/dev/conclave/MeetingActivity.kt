package dev.conclave

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import org.json.JSONObject

internal data class MeetingActivityFeed(
    val agents: Map<String, JSONObject> = emptyMap(), val tasks: List<JSONObject> = emptyList(),
) {
    fun merge(payload: JSONObject): MeetingActivityFeed {
        val next = agents.toMutableMap()
        payload.optJSONObject("agents")?.let { changed ->
            changed.keys().forEach { id ->
                val data = changed.optJSONObject(id)
                if (data == null) next.remove(id) else next[id] = data
            }
        }
        return MeetingActivityFeed(next, payload.optJSONArray("tasks").objects { it })
    }
}

private fun duration(ms: Long): String = when {
    ms < 1000 -> "${ms.coerceAtLeast(0)}ms"
    ms < 60000 -> "${ms / 1000}s"
    else -> "${ms / 60000}m ${ms / 1000 % 60}s"
}

internal fun activityStatus(feed: MeetingActivityFeed, m: Meeting, id: String, status: TileStatus?, name: (String) -> String): String {
    val activity = feed.agents[id]
    val active = activity?.optJSONObject("active").takeUnless { m.state == "ended" }
    val last = active ?: activity?.optJSONArray("calls").objects { it }.lastOrNull()
    val waiting = if (m.state == "running" && id in m.queue) (m.waiting - id).joinToString(transform = name) else ""
    val delegated = feed.tasks.filter { it.optString("from") == id && it.optString("state") in setOf("queued", "running") }
        .map { name(it.optString("to")) }.distinct().joinToString()
    val elapsed = when {
        active != null -> duration(System.currentTimeMillis() - active.optLong("at"))
        last != null && !last.isNull("end") && last.optBoolean("running") -> duration(last.optLong("end") - last.optLong("at"))
        else -> null
    }
    return listOfNotNull(last?.let { it.str("step") ?: it.str("name") }, last?.str("detail"), elapsed,
        activity?.str("model"), activity?.str("tokens")?.let { "$it tokens" },
        activity?.str("planRemaining")?.let { "Plan $it% left" }, activity?.str("context")?.let { "Ctx $it%" },
        activity?.takeUnless { it.isNull("test") }?.let { if (it.optBoolean("test")) "Tests passed" else "Tests failed" },
        "Over 1 min".takeIf { activity?.optBoolean("long") == true },
        "Quiet 3 min".takeIf { activity?.optBoolean("quiet") == true },
        "Failed".takeIf { activity?.optBoolean("failed") == true },
        "Repeated".takeIf { activity?.optBoolean("repeated") == true },
        "Loop".takeIf { activity?.optBoolean("loop") == true },
        "Waiting on $waiting".takeIf { waiting.isNotEmpty() },
        "Task with $delegated".takeIf { delegated.isNotEmpty() },
        "Stalled".takeIf { status?.mood == TileMood.Stuck }).joinToString(" · ")
}

@Composable
internal fun MeetingActivityDetails(feed: MeetingActivityFeed, m: Meeting, id: String, status: TileStatus?, name: (String) -> String) {
    val activity = feed.agents[id]
    val ticker = activityStatus(feed, m, id, status, name)
    Text(name(id), style = webText(15, FontWeight.Bold))
    if (ticker.isNotEmpty()) Meta(ticker)
    activity?.str("prompt")?.let { ActivityLabel("Last prompt", it) }
    activity?.str("thought")?.let { ActivityLabel("Latest thought", it) }
    activity?.optJSONObject("counts")?.let { counts ->
        val text = counts.keys().asSequence().joinToString(" · ") { "$it ×${counts.optInt(it)}" }
        if (text.isNotEmpty()) ActivityLabel("Tool counts", text)
    }
    val calls = activity?.optJSONArray("calls").objects { it }
    if (calls.isNotEmpty()) {
        Text("Recent calls", style = webText(14, FontWeight.Bold))
        calls.asReversed().forEach { call ->
            val time = if (!call.isNull("end") && call.optBoolean("running")) " · " + duration(call.optLong("end") - call.optLong("at")) else ""
            Text(call.optString("name") + time + if (call.optBoolean("ok", true)) "" else " · Failed")
            call.str("detail")?.let { SelectionContainer { Text(it) } }
        }
    }
    if (activity == null && ticker.isEmpty()) Meta("No recorded activity.")
}

@Composable
private fun ActivityLabel(label: String, value: String) {
    Text(label, style = webText(14, FontWeight.Bold))
    SelectionContainer { Text(value) }
}

@Composable
internal fun MeetingTree(tasks: List<JSONObject>, name: (String) -> String) {
    val rows = remember(tasks) {
        val children = linkedMapOf<String, MutableMap<String, String>>()
        val targets = mutableSetOf<String>()
        tasks.forEach { task ->
            val from = task.optString("from")
            val to = task.optString("to")
            children.getOrPut(from) { linkedMapOf() }.putIfAbsent(to, task.optString("state"))
            targets.add(to)
        }
        val expanded = mutableSetOf<String>()
        buildList {
            fun visit(id: String, state: String, depth: Int) {
                add(Triple(id, state, depth))
                if (expanded.add(id)) children[id]?.forEach { (to, state) -> visit(to, state, depth + 1) }
            }
            children.keys.sortedBy { it in targets }.forEach { if (it !in expanded) visit(it, "", 0) }
        }
    }
    Text("Delegation tree", style = webText(15, FontWeight.Bold))
    if (rows.isEmpty()) Meta("No delegations in this room.")
    rows.forEach { (id, state, depth) ->
        Text("• ${name(id)}" + if (state.isBlank()) "" else " · $state", Modifier.padding(start = (depth.coerceAtMost(7) * 14).dp))
    }
}

internal data class RoomStage(val kind: String, val agent: String? = null, val call: JSONObject? = null, val sessionId: String? = null) {
    val key get() = Triple(kind, agent, sessionId)
}

private val stageLabels = mapOf("live" to "Live terminal", "terminal" to "Terminal", "editor" to "Editor",
    "tests" to "Test run", "tasks" to "Tasks")
private val taskLabels = mapOf("pending" to "Pending", "in_progress" to "In progress", "completed" to "Done",
    "queued" to "Queued", "running" to "Running", "done" to "Done", "failed" to "Failed", "cancelled" to "Cancelled")

internal fun stageCandidate(m: Meeting, feed: MeetingActivityFeed, sessions: Map<String, SessionInfo>, now: Long): RoomStage? {
    val candidates = m.participants.mapNotNull { id ->
        val entry = feed.agents[id] ?: return@mapNotNull null
        val sid = entry.str("sessionId")
        val session = sessions[id]
        if (session != null && session.id.isNotEmpty() && session.id != sid) return@mapNotNull null
        val active = entry.optJSONObject("active")?.takeIf { it.optJSONObject("screen") != null }
        val call = active ?: entry.optJSONArray("calls").objects { it }.lastOrNull { it.optJSONObject("screen") != null }
            ?: return@mapNotNull null
        val working = active != null || session?.isWorking == true
        if (!working && now - call.optLong("end", call.optLong("at")) > 30000) return@mapNotNull null
        val kind = call.optJSONObject("screen")?.str("kind") ?: return@mapNotNull null
        val view = if (kind == "terminal" && testResults(call.optString("output")) != null) "tests" else kind
        RoomStage(view, id, call, sid) to working
    }
    return candidates.maxWithOrNull(compareBy<Pair<RoomStage, Boolean>> { it.second }.thenBy { it.first.call?.optLong("at") })
        ?.first ?: RoomStage("tasks").takeIf { feed.tasks.any { it.optString("state") in setOf("queued", "running") } }
}

@Composable
internal fun meetingStageView(
    m: Meeting, feed: MeetingActivityFeed, sessions: Map<String, SessionInfo>, pinned: RoomStage?,
    shared: SessionInfo?, foreground: Boolean,
): RoomStage? {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var since by remember { mutableLongStateOf(0L) }
    var current by remember { mutableStateOf<RoomStage?>(null) }
    LaunchedEffect(foreground, m.state) {
        if (foreground && m.state != "ended") while (true) {
            now = System.currentTimeMillis()
            delay(1000)
        }
    }
    if (m.state == "ended") return null
    val explicit = shared?.let { RoomStage("live", m.shared, sessionId = it.id) }
    val candidate = if (foreground) stageCandidate(m, feed, sessions, now) else current
    val validPin = pinned?.takeIf { it.agent == null || (it.agent in m.participants &&
        (sessions[it.agent]?.id.isNullOrEmpty() || it.sessionId == sessions[it.agent]?.id)) }
    val next = validPin?.let { pin ->
        when {
            pin.agent == null && pin.kind == "tasks" -> pin.copy(call = feed.agents.values.flatMap { it.optJSONArray("calls").objects { call -> call } }
                .filter { it.optJSONObject("screen")?.str("kind") == "tasks" }.maxByOrNull { it.optLong("at") })
            candidate?.key == pin.key -> candidate
            else -> pin
        }
    } ?: explicit ?: candidate
    LaunchedEffect(next?.key, current?.key) {
        if (next?.key != current?.key) {
            if (explicit == null && validPin == null && current != null)
                delay((since + 4000 - SystemClock.elapsedRealtime()).coerceAtLeast(0))
            current = next
            since = SystemClock.elapsedRealtime()
        }
    }
    val shown = if (validPin != null || explicit != null || current?.kind == "live" || current?.key == next?.key) next else current
    shown ?: return null
    val data = shown.agent?.let(feed.agents::get) ?: return shown
    val call = shown.call ?: return shown
    if (data.str("sessionId") != shown.sessionId) return shown
    val calls = data.optJSONArray("calls").objects { it }
    val latest = if (shown.kind == "tasks") calls.lastOrNull { it.optJSONObject("screen")?.str("kind") == "tasks" }
        else (calls + listOfNotNull(data.optJSONObject("active"))).lastOrNull { it.optString("call") == call.optString("call") }
    return shown.copy(call = latest ?: call)
}

@Composable
internal fun MeetingStage(
    api: Api, nav: Nav, view: RoomStage, shared: SessionInfo?, tasks: List<JSONObject>, name: (String) -> String,
    modifier: Modifier, foreground: Boolean, pinned: Boolean, pin: (RoomStage?) -> Unit, stop: () -> Unit,
) {
    val label = stageLabels[view.kind] ?: view.kind
    val presenter = view.agent
    var follow by remember(view.key) { mutableStateOf(true) }
    val scroll = key(view.key) { rememberScrollState() }
    val output = view.call?.optString("output").orEmpty()
    LaunchedEffect(output, follow, scroll.maxValue) {
        if (follow && output.isNotEmpty() && scroll.maxValue != Int.MAX_VALUE) scroll.scrollTo(scroll.maxValue)
    }
    Column(modifier.fillMaxWidth().background(Web.surface, Web.panel)) {
        Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Column(Modifier.weight(1f)) {
                Text(presenter?.let(name) ?: label, style = webText(14, FontWeight.Bold))
                if (presenter != null) Meta(label)
            }
            if (view.kind != "tasks") MeetingSmall("Tasks", { pin(RoomStage("tasks")) })
            MeetingSmall(if (pinned) "Unpin" else "Pin", { pin(if (pinned) null else view) }, active = pinned)
            if (view.kind == "terminal") MeetingSmall("Follow scroll", { follow = !follow }, active = follow)
        }
        HorizontalDivider(color = Web.border)
        if (view.kind == "live" && shared != null && foreground) {
            key(shared.id) {
                TerminalScreen(api, shared, null, nav::signedOut, showHeader = false, meetingStopShare = stop)
            }
        } else if (view.kind != "live") {
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                val screen = view.call?.optJSONObject("screen")
                when (view.kind) {
                    "tasks" -> {
                        val plan = screen?.optJSONArray("items").objects { it }
                        if (plan.isNotEmpty()) {
                            Text("Plan", style = webText(14, FontWeight.Bold))
                            plan.forEach { Text("${it.optString("title")} · ${taskLabels[it.optString("status")] ?: "Pending"}") }
                        }
                        if (tasks.isNotEmpty()) {
                            Text("Delegated tasks", style = webText(14, FontWeight.Bold))
                            tasks.forEach { task ->
                                Text("${task.optString("title", "Task")} · ${name(task.optString("from"))} → ${name(task.optString("to"))} · ${taskLabels[task.optString("state")].orEmpty()}")
                            }
                        }
                        if (plan.isEmpty() && tasks.isEmpty()) Meta("No tasks in this meeting yet.")
                    }
                    "editor" -> {
                        val file = screen?.str("file")
                        val preview = screen?.str("patch") ?: screen?.str("text")
                        if (file != null) Text(file, style = webText(14, FontWeight.Bold))
                        if (preview == null) Meta("${file ?: "Edit"} · No preview available.")
                        else SelectionContainer {
                            Column {
                                preview.lineSequence().take(160).forEach { line ->
                                    val fill = when (line.firstOrNull()) {
                                        '+' -> Web.successFill
                                        '-' -> Web.errorFill
                                        else -> Web.surface
                                    }
                                    Text(line, Modifier.fillMaxWidth().background(fill), style = webText(12).copy(fontFamily = Web.mono))
                                }
                            }
                        }
                    }
                    "tests" -> testResults(output)?.let { result ->
                        Text("${result.unit} · ${result.passed + result.failed + result.skipped}", style = webText(14, FontWeight.Bold))
                        Row(Modifier.fillMaxWidth().height(8.dp)) {
                            if (result.passed > 0) Spacer(Modifier.weight(result.passed.toFloat()).fillMaxHeight().background(Web.ok))
                            if (result.failed > 0) Spacer(Modifier.weight(result.failed.toFloat()).fillMaxHeight().background(Web.error))
                            if (result.skipped > 0) Spacer(Modifier.weight(result.skipped.toFloat()).fillMaxHeight().background(Web.borderStrong))
                        }
                        Text("${result.passed} passed · ${result.failed} failed · ${result.skipped} skipped")
                        if (result.failures.isNotEmpty()) {
                            Text("Failures", style = webText(14, FontWeight.Bold))
                            result.failures.forEach { Text("• $it") }
                        }
                    }
                    "terminal" -> {
                        SelectionContainer {
                            Text(listOfNotNull(view.call?.str("detail")?.let { "$ $it" }, output.ifBlank { null }).joinToString("\n\n"),
                                style = webText(12).copy(fontFamily = Web.mono))
                        }
                        if (output.isEmpty()) Meta(if (view.call?.isNull("end") != false) "Waiting for output…" else "No output recorded.")
                    }
                }
            }
        }
    }
}

private data class TestResults(val unit: String, val passed: Long, val failed: Long, val skipped: Long, val failures: List<String>)

private fun testResults(output: String): TestResults? {
    val lines = output.take(4000).lines()
    val summary = lines.lastOrNull { Regex("""^\s*(?:Tests(?::|\s{2,})\s*\d|=+\s*\d.*\bin [\d.]+s\s*=+\s*$)""").containsMatchIn(it) }
    val suites = summary?.let(::listOf) ?: lines.filter { Regex("""^test result: (?:ok|FAILED)\. \d""").containsMatchIn(it) }
    if (suites.isNotEmpty()) {
        fun count(status: String): Long {
            val pattern = Regex("""\b(\d{1,9}) $status\b""")
            return suites.sumOf { pattern.find(it)?.groupValues?.get(1)?.toLongOrNull() ?: 0L }
        }
        val failures = lines.mapNotNull { Regex("""^\s*(?:(?:FAIL(?:ED)?|ERROR)\s+(.+?)\s*(?: - .*|$)|●\s+(.+)|test (.+) \.\.\. FAILED\s*$)""")
            .find(it)?.groupValues?.drop(1)?.firstOrNull(String::isNotBlank) }.distinct().take(12)
        val result = TestResults("Tests", count("passed") + count("xpassed"), count("failed") + count("errors?"),
            count("skipped") + count("ignored") + count("pending") + count("todo") + count("xfailed"), failures)
        return result.takeIf { it.passed + it.failed + it.skipped > 0 }
    }
    val tests = lines.mapNotNull { Regex("""^\s*--- (PASS|FAIL|SKIP): (.+?) \([\d.]+s\)\s*$""").find(it) }
    val passed = tests.count { it.groupValues[1] == "PASS" }.toLong()
    val skipped = tests.count { it.groupValues[1] == "SKIP" }.toLong()
    val failures = tests.filter { it.groupValues[1] == "FAIL" }.map { it.groupValues[2] }
    if (passed > 0 || skipped > 0) return TestResults("Tests", passed, failures.size.toLong(), skipped, failures.distinct().take(12))
    val packages = lines.mapNotNull { Regex("""^(ok|FAIL|\?)\s+(\S+)\s+(?:[\d.]+s|\(cached\)|\[(?:no test files|(?:build|setup) failed)\])\s*$""").find(it) }
    if (packages.isEmpty()) return if (failures.isEmpty()) null else TestResults("Tests", 0, failures.size.toLong(), 0, failures.distinct().take(12))
    return TestResults("Packages", packages.count { it.groupValues[1] == "ok" }.toLong(),
        packages.count { it.groupValues[1] == "FAIL" }.toLong(), packages.count { it.groupValues[1] == "?" }.toLong(),
        (failures.ifEmpty { packages.filter { it.groupValues[1] == "FAIL" }.map { it.groupValues[2] } }).distinct().take(12))
}
