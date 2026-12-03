package dev.conclave

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.json.JSONObject
import kotlin.math.cos
import kotlin.math.sin

private data class LibrarySkill(val agent: Agent, val value: JSONObject) {
    val name get() = value.optString("name")
    val status get() = value.optString("status")
    val version get() = value.optInt("version")
    val pinned get() = value.optBoolean("pinned")
    val shared get() = value.optBoolean("shared")
    val path get() = "api/agents/${enc(agent.id)}/skills/${enc(name)}"
}

private val skillFilters = listOf("All", "Waiting for OK", "Active", "Pinned", "Archived")

private fun LibrarySkill.matches(filter: String) = when (filter) {
    "Waiting for OK" -> status == "draft"
    "Active" -> status == "active"
    "Pinned" -> pinned
    "Archived" -> status == "archived"
    else -> status != "archived"
}

@Composable
internal fun SkillsPage(api: Api, nav: Nav, live: Live) {
    val directory = workData(nav, api) { Parse.agents(api.get("api/agents")) }
    var filter by remember { mutableStateOf("All") }
    var teach by remember { mutableStateOf(false) }
    var reviewResult by remember { mutableStateOf<String?>(null) }
    WorkPage {
        Head("Skills")
        Meta("Procedures agents reuse. New ones an agent learns stay off until you approve them.")
        reviewResult?.let { Meta(it, Web.ok) }
        WorkResult(directory) { agents ->
            val all = workData(nav, api, agents, live.generation) {
                val shared = mutableSetOf<String>()
                agents.flatMap { a ->
                    api.get("api/agents/${enc(a.id)}/skills").rows().map { LibrarySkill(a, it) }
                }.filter { !it.shared || shared.add(it.name) }
            }
            val counts = workData(nav, api, agents, all.revision) {
                agents.flatMap { a ->
                    JSONObject(api.get("api/agents/${enc(a.id)}/insights")).optJSONObject("skills").rows("uses")
                }.groupBy { it.optString("name") }.mapValues { (_, rows) -> rows.sumOf { it.optInt("count") } }
            }
            if (!all.value.isNullOrEmpty()) WorkButton("Teach a skill (/learn)") { teach = !teach }
            if (teach) TeachSkill(api, nav, agents, all::reload) { teach = false }
            WorkResult(all) { skills ->
                if (skills.isEmpty()) {
                    Section("No skills yet")
                    Meta("An agent writes a skill when it works out how to do something, and asks your OK before using it. You can also teach one yourself.")
                    if (agents.isEmpty()) WorkButton("Open Agents", true) { nav.push(Screen.Global(Destination.Agents)) }
                    else if (!teach) WorkButton("Teach a skill", true) { teach = true }
                } else {
                    val labels = skillFilters.map { f -> "$f ${skills.count { it.matches(f) }}" }
                    WorkTabs(labels, labels[skillFilters.indexOf(filter)]) { filter = skillFilters[labels.indexOf(it)] }
                    if (filter == "All" || filter == "Waiting for OK") {
                        Section("Waiting for your OK")
                        val waiting = skills.filter { it.status == "draft" }
                        if (waiting.isEmpty()) Meta("New skills that need approval will appear here.")
                        waiting.forEach { s -> key(s.path, s.version) { WaitingSkill(api, nav, s, all::reload) { reviewResult = it } } }
                    }
                    if (filter != "Waiting for OK") {
                        Section("Library")
                        val emptyText = when (filter) {
                            "Active" -> "Approved skills appear here."
                            "Pinned" -> "Pin a skill to keep it here."
                            "Archived" -> "Archived and rejected skills appear here."
                            else -> "No skills here."
                        }
                        SkillLibrary(api, nav, skills.filter { it.matches(filter) && (filter != "All" || it.status != "draft") },
                            counts.value.orEmpty(), all::reload, emptyText)
                    }
                }
            }
        }
    }
}

@Composable
private fun TeachSkill(api: Api, nav: Nav, agents: List<Agent>, reload: () -> Unit, close: () -> Unit) {
    var agent by remember { mutableStateOf("") }
    var text by remember { mutableStateOf("") }
    var submitted by remember { mutableIntStateOf(0) }
    val id = agent.ifEmpty { agents.firstOrNull()?.id.orEmpty() }
    LaunchedEffect(submitted) {
        if (submitted > 0) {
            delay(4000)
            reload()
        }
    }
    WorkBox {
        Section("Teach a skill")
        Choice("Agent", id, agents.map { it.id to it.name }) { agent = it }
        WorkField("How to do it", text, 5) { text = it }
        WithWorkActions(nav) { state, run ->
            Actions {
                WorkButton(if (state.busy) "Starting…" else "Teach", true, text.isNotBlank() && id.isNotEmpty() && !state.busy) {
                    run {
                        api.post("api/agents/${enc(id)}/learn", json("text" to text))
                        text = ""
                        state.status = "Learning in the background. The skill shows up under \"Waiting for OK\"."
                        submitted++
                    }
                }
                WorkButton("Close", enabled = !state.busy, click = close)
            }
        }
    }
}

@Composable
internal fun AgentSkillLibrary(api: Api, nav: Nav, agent: Agent) {
    val skills = workData(nav, api, agent.id) {
        api.get("api/agents/${enc(agent.id)}/skills").rows().map { LibrarySkill(agent, it) }
    }
    WorkResult(skills) { SkillLibrary(api, nav, it, emptyMap(), skills::reload) }
}

@Composable
private fun SkillFiles(api: Api, nav: Nav, path: String, value: JSONObject) {
    value.optJSONArray("files").strings().forEach { file -> key(file) {
        var open by remember { mutableStateOf(false) }
        QuietButton({ open = !open }) { Text(file) }
        if (open) {
            val result = workData(nav, api, path, file) { JSONObject(api.get("$path/file?file=${enc(file)}")) }
            WorkResult(result) { PlainExcerpt(it.optString("content")) }
        }
    } }
}

@Composable
private fun WaitingSkill(api: Api, nav: Nav, s: LibrarySkill, reload: () -> Unit, reviewed: (String) -> Unit) {
    val detail = workData(nav, api, s.path, s.version) { JSONObject(api.get(s.path)) }
    var edit by remember { mutableStateOf(false) }
    var description by remember { mutableStateOf("") }
    var body by remember { mutableStateOf("") }
    WorkBox {
        Strong(s.name)
        Meta("${if (s.shared) "shared" else s.agent.name} · v${s.version} · ${if (s.value.str("blocked") != null) "Scan: held" else "Scan: clean"}")
        Meta(s.value.optString("description"))
        s.value.str("blocked")?.let { Meta(it, Web.errorInk) }
        WithWorkActions(nav) { state, run ->
            if (edit) {
                WorkField("Description", description, enabled = !state.busy) { description = it }
                WorkField("Skill", body, 12) { body = it }
                Actions {
                    WorkButton(if (state.busy) "Saving…" else "Save changes", true, !state.busy) {
                        run {
                            api.patch(s.path, json("description" to description, "body" to body))
                            edit = false
                            state.status = "Saved ${s.name}. Review it before approving."
                            reload()
                        }
                    }
                    WorkButton("Cancel", enabled = !state.busy) { edit = false }
                }
            } else {
                if (state.busy) Meta("Updating skill…")
                WorkResult(detail) {
                    Excerpt("Read it", it.optString("body"))
                    SkillFiles(api, nav, s.path, it)
                }
                Actions {
                    WorkButton("Approve", true, !state.busy) {
                        run {
                            api.post("${s.path}/state", json("status" to "active"))
                            reviewed("${s.name} is active. Agents can use it now.")
                            reload()
                        }
                    }
                    WorkButton("Edit", enabled = detail.value != null && !state.busy) {
                        description = s.value.optString("description")
                        body = detail.value?.optString("body").orEmpty()
                        edit = true
                    }
                    WorkButton("Reject", enabled = !state.busy) {
                        run {
                            api.post("${s.path}/state", json("status" to "archived"))
                            reviewed("${s.name} was archived. Find it under Archived.")
                            reload()
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SkillLibrary(api: Api, nav: Nav, skills: List<LibrarySkill>, counts: Map<String, Int>, reload: () -> Unit, emptyText: String = "No skills here.") {
    var open by remember { mutableStateOf<String?>(null) }
    val selected = skills.find { it.path == open }
    if (selected != null) {
        val value = workData(nav, api, selected.path, selected.version) { JSONObject(api.get(selected.path)) }
        WorkBox {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Strong(selected.name) }
                WorkButton("Close") { open = null }
            }
            WorkResult(value) {
                PlainExcerpt(it.optString("body"))
                SkillFiles(api, nav, selected.path, it)
            }
        }
    }
    if (skills.isEmpty()) Meta(emptyText)
    skills.forEach { s -> key(s.path) {
        var previous by remember { mutableStateOf<Int?>(null) }
        WithWorkActions(nav) { state, run ->
            QuietButton({ open = s.path }) { Text(s.name) }
            Meta(listOfNotNull(if (s.shared) "shared" else s.agent.name, "${counts[s.name] ?: 0} times", "v${s.version}",
                "pinned".takeIf { s.pinned }, s.status.takeUnless { it == "active" }?.let { if (it == "draft") "waiting" else it })
                .joinToString(" · "))
            Meta(s.value.optString("description"))
            if (state.busy) Meta("Updating skill…")
            fun change(body: JSONObject) = run {
                api.post("${s.path}/state", body)
                state.status = when (body.str("status")) {
                    "active" -> "${s.name} is active. Agents can use it now."
                    "archived" -> "${s.name} was archived. Find it under Archived."
                    else -> if (body.optBoolean("pinned")) "${s.name} was pinned." else "${s.name} was unpinned."
                }
                reload()
            }
            Actions {
                if (s.status == "draft") WorkButton("Approve", true, !state.busy) { change(json("status" to "active")) }
                WorkButton(if (s.pinned) "Unpin" else "Pin", enabled = !state.busy) { change(json("pinned" to !s.pinned)) }
                if (s.version > 1) WorkButton("Revert", enabled = !state.busy) {
                    run {
                        previous = api.get("${s.path}/history").rows().firstOrNull { it.optInt("version") < s.version }?.optInt("version")
                        if (previous == null) state.status = "There is no earlier version."
                    }
                }
                val archived = s.status == "archived"
                WorkButton(if (archived) "Restore" else if (s.status == "draft") "Reject" else "Archive", enabled = !state.busy) {
                    change(json("status" to if (archived) "active" else "archived"))
                }
            }
            previous?.let { version ->
                ConfirmWork("Go back to version $version?", "Revert", { previous = null }) {
                    run { api.post("${s.path}/revert", json("version" to version)); reload() }
                }
            }
        }
        HorizontalDivider()
    } }
}

@Composable
internal fun LearningPage(api: Api, nav: Nav) {
    val directory = workData(nav, api) { Parse.agents(api.get("api/agents")) }
    val learned = workData(nav, api) { api.get("api/agents/learned?limit=200").rows() }
    var pick by remember { mutableStateOf("") }
    var period by remember { mutableStateOf("7") }
    val agents = directory.value.orEmpty()
    val agent = agents.find { it.id == pick } ?: agents.firstOrNull()
    val graph: @Composable () -> Unit = {
        Head("Learning graph")
        Meta("What one agent knows: its skills and memories. Lines join related ones; dashed lines share words.")
        WorkResult(directory) {
            if (agent != null) {
                Choice("Agent", agent.id, it.map { a -> a.id to a.name }) { pick = it }
                KnowledgeGraph(api, nav, agent)
                Meta("● skill · ○ memory · dashed line: shared words")
            } else WorkBox {
                Strong("No agents yet")
                Meta("Agents' skills and memories appear here as they learn.")
                WorkButton("Open Agents", primary = true) { nav.push(Screen.Global(Destination.Agents)) }
            }
        }
    }
    val feed: @Composable () -> Unit = {
        Section("What agents learned")
        Choice("Period", period, listOf("1" to "Today", "7" to "Last 7 days", "30" to "Last 30 days", "0" to "All time")) { period = it }
        QuietButton({ nav.push(Screen.Global(Destination.Skills)) }) { Text("Review waiting skills") }
        WorkResult(learned) { all ->
            val since = if (period == "0") 0 else System.currentTimeMillis() - period.toLong() * 86_400_000
            val shown = all.filter { it.optLong("at") >= since }
            if (shown.isEmpty()) Meta("Nothing learned in this period.")
            shown.forEach { e ->
                WorkBox {
                    Meta("${agentName(agents, e.optString("agentId"))} · ${if (e.optString("status") == "draft") "skill waiting" else "skill"}")
                    Text("${e.optString("name")} v${e.optInt("version")}")
                    Meta(listOfNotNull(ago(e.optLong("at")), e.str("blocked")).joinToString(" · "))
                }
            }
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        if (maxWidth >= 800.dp) Row {
            WorkColumn(Modifier.weight(1f).fillMaxHeight()) { graph() }
            WorkColumn(Modifier.width(360.dp).fillMaxHeight().background(Web.surface2)) { feed() }
        } else WorkColumn { graph(); feed() }
    }
}

@Composable
private fun KnowledgeGraph(api: Api, nav: Nav, agent: Agent) {
    val graph = workData(nav, api, agent.id) { JSONObject(api.get("api/agents/${enc(agent.id)}/graph")) }
    val measurer = rememberTextMeasurer()
    WorkResult(graph) { g ->
        val nodes = g.rows("nodes")
        val edges = g.rows("edges")
        if (nodes.isEmpty()) {
            Section("${agent.name} has learned nothing yet")
            Meta("Skills and memories appear here once ${agent.name} finishes a session and writes them down.")
        } else Canvas(Modifier.fillMaxWidth().heightIn(max = 410.dp).aspectRatio(400f / 360f).border(1.dp, Web.border, Web.panel)
            .semantics { contentDescription = "Knowledge of ${agent.name}: " + nodes.joinToString { it.optString("label") } }) {
            val scale = minOf(size.width / 400, size.height / 360)
            val center = Offset(size.width / 2, size.height / 2)
            val positions = nodes.mapIndexed { index, node ->
                val angle = 2 * Math.PI * index / nodes.size
                node.id() to (center + Offset(cos(angle).toFloat() * 150 * scale, sin(angle).toFloat() * 150 * scale))
            }.toMap()
            edges.forEach { edge ->
                val a = positions[edge.optString("from")]
                val b = positions[edge.optString("to")]
                if (a != null && b != null) drawLine(Web.borderStrong, a, b, strokeWidth = 1.dp.toPx(),
                    pathEffect = if (edge.optString("kind") == "keywords") PathEffect.dashPathEffect(floatArrayOf(5 * scale, 4 * scale)) else null)
            }
            nodes.forEach { node ->
                val p = positions.getValue(node.id())
                if (node.optString("kind") == "skill") drawCircle(Web.accent, 7 * scale, p)
                else drawCircle(Web.accent, 7 * scale, p, style = Stroke(1.5.dp.toPx()))
                val label = measurer.measure(node.optString("label").take(18), TextStyle(color = Web.text, fontSize = 11.sp), maxLines = 1)
                drawText(label, topLeft = Offset((p.x - label.size.width / 2).coerceIn(0f, (size.width - label.size.width).coerceAtLeast(0f)),
                    p.y + 9 * scale))
            }
        }
    }
}
