package dev.conclave

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

@Composable
fun MeetingScreen(api: Api, live: Live, ws: Workspace, meetingId: String, nav: Nav) {
    val scope = rememberCoroutineScope()
    var meeting by remember { mutableStateOf<Meeting?>(null) }
    var agents by remember { mutableStateOf<Map<String, Agent>>(emptyMap()) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(meetingId) {
        runCatching {
            agents = Parse.agents(api.get("api/agents")).associateBy { it.id }
            meeting = Parse.meeting(JSONObject(api.get("api/meetings/${enc(meetingId)}")))
        }.onFailure { if (it is Unauthorized) nav.signedOut() else error = it.message }
    }
    LaunchedEffect(meetingId) {
        live.events.collect { (name, o) ->
            if (name == "agent:meeting") o.optJSONObject("meeting")?.let { if (it.optString("id") == meetingId) meeting = Parse.meeting(it) }
        }
    }
    fun nameOf(id: String) = if (id == "human") "You" else agents[id]?.name ?: id
    fun act(action: String, body: JSONObject = JSONObject()) = scope.launch {
        error = null
        runCatching { api.post("api/meetings/${enc(meetingId)}/$action", body) }
            .onSuccess { r -> runCatching { meeting = Parse.meeting(JSONObject(r)) } }
            .onFailure { error = it.message }
    }
    fun openTerminal(agentId: String) = scope.launch {
        runCatching { JSONObject(api.get("api/workspaces/${enc(ws.id)}/agents/${enc(agentId)}/session")) }
            .onSuccess { s ->
                val sid = s.optString("sessionId")
                if (sid.isEmpty()) error = "${nameOf(agentId)} has no running session."
                else nav.push(Screen.Terminal(SessionInfo(sid, nameOf(agentId), "", "", s.optBoolean("working"), "")))
            }
            .onFailure { error = it.message }
    }

    val m = meeting
    Column(Modifier.fillMaxSize().imePadding()) {
        Bar(m?.topic ?: "Meeting", sub = m?.let { "${modeLabel(it.mode)} · ${it.state} · round ${it.round}/${it.maxRounds}" }, onBack = { nav.pop() }) {
            when (m?.state) {
                "draft" -> QuietButton(onClick = { act("start") }) { Text("Start") }
                "running" -> { QuietButton(onClick = { act("pause") }) { Text("Pause") }; QuietButton(onClick = { act("end") }) { Text("End") } }
                "paused" -> { QuietButton(onClick = { act("resume") }) { Text("Resume") }; QuietButton(onClick = { act("end") }) { Text("End") } }
            }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(12.dp, 4.dp)) }
        if (m == null) return@Column
        BoxWithConstraints(Modifier.weight(1f)) {
            val wide = maxWidth >= 840.dp
            val tiles: @Composable (Modifier, Int) -> Unit = { mod, cols ->
                Column(mod.verticalScroll(rememberScrollState()).padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    m.participants.chunked(cols).forEach { row ->
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            row.forEach { id -> Tile(agents[id], id, speaking = id in m.waiting, moderator = id == m.moderator, Modifier.weight(1f)) { openTerminal(id) } }
                            repeat(cols - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                    if (m.state == "ended") Outcome(m)
                }
            }
            val talk: @Composable (Modifier) -> Unit = { mod ->
                Column(mod) {
                    Transcript(m, ::nameOf, Modifier.weight(1f))
                    if (m.state == "running" || m.state == "paused") {
                        Composer("Say something to everyone") { text ->
                            val r = api.post("api/meetings/${enc(meetingId)}/instruct", JSONObject().put("text", text))
                            runCatching { meeting = Parse.meeting(JSONObject(r)) }
                        }
                    }
                }
            }
            if (wide) Row(Modifier.fillMaxSize()) {
                tiles(Modifier.weight(1f).fillMaxHeight(), 2)
                VerticalDivider()
                talk(Modifier.width(420.dp).fillMaxHeight())
            } else Column(Modifier.fillMaxSize()) {
                tiles(Modifier.fillMaxWidth().height(if (m.state == "ended") 320.dp else 200.dp), 2)
                talk(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun Tile(agent: Agent?, id: String, speaking: Boolean, moderator: Boolean, mod: Modifier, onClick: () -> Unit) {
    val name = agent?.name ?: id
    Card(
        mod.clickable(onClick = onClick),
        shape = Web.panel, colors = CardDefaults.cardColors(containerColor = Web.surface),
        border = if (speaking) BorderStroke(2.dp, Color(0xFF81C995)) else BorderStroke(Web.stroke, Web.border),
    ) {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Initial(name, authorColor("agent", name))
            Spacer(Modifier.width(10.dp))
            Column {
                Text(name, fontWeight = FontWeight.Bold)
                Text(listOfNotNull(agent?.role?.ifEmpty { null }, agent?.cli?.ifEmpty { null }).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, maxLines = 1)
                Text(listOfNotNull(if (speaking) "speaking…" else null, if (moderator) "moderator" else null).joinToString(" · ").ifEmpty { " " },
                    style = MaterialTheme.typography.labelSmall, color = Color(0xFF81C995))
            }
        }
    }
}

@Composable
private fun Outcome(m: Meeting) {
    Card(Modifier.fillMaxWidth(), shape = Web.panel, colors = CardDefaults.cardColors(containerColor = Web.surface),
        border = BorderStroke(Web.stroke, Web.border)) {
        SelectionContainer {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Summary", fontWeight = FontWeight.Bold)
                Text(m.summary.ifEmpty { m.endedReason ?: "No summary." })
                if (m.decisions.isNotEmpty()) {
                    Text("Decisions", fontWeight = FontWeight.Bold)
                    m.decisions.forEach { Text("• $it") }
                }
            }
        }
    }
}

@Composable
private fun Transcript(m: Meeting, nameOf: (String) -> String, mod: Modifier) {
    val state = rememberLazyListState()
    LaunchedEffect(m.turns.size) { if (m.turns.isNotEmpty()) state.scrollToItem(m.turns.size - 1) }
    LazyColumn(mod, state = state) {
        items(m.turns) { t ->
            val who = nameOf(t.by)
            Row(Modifier.fillMaxWidth().padding(12.dp, 6.dp)) {
                Initial(who, authorColor(if (t.by == "human") "human" else "agent", who))
                Spacer(Modifier.width(10.dp))
                Column {
                    Text("$who · round ${t.round}", style = MaterialTheme.typography.labelMedium)
                    val body = when {
                        t.skipped != null -> "(skipped: ${t.skipped})"
                        t.pass -> "(passed)"
                        else -> t.text
                    }
                    SelectionContainer { Text(body) }
                }
            }
        }
        if (m.turns.isEmpty()) item { Text("Nobody has spoken yet.", modifier = Modifier.padding(16.dp)) }
    }
}

@Composable
fun NewMeetingScreen(api: Api, ws: Workspace, channel: String, nav: Nav) {
    val scope = rememberCoroutineScope()
    var agents by remember { mutableStateOf<List<Agent>>(emptyList()) }
    var topic by remember { mutableStateOf("") }
    var mode by remember { mutableStateOf("standup") }
    val defaults = remember { api.meetingDefaults() }
    var rounds by remember { mutableStateOf(defaults.getInt("maxRounds")) }
    val picked = remember { mutableStateListOf<String>() } // in the order the user ticks them (debate order)
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(ws.id) {
        runCatching { agents = Parse.agents(api.get("api/agents")).filter { it.id in ws.agents } }
            .onFailure { error = it.message }
    }
    Column(Modifier.fillMaxSize().imePadding()) {
        Bar("Start meeting", sub = "Posts the summary to #$channel", onBack = { nav.pop() })
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            WebField(topic, { topic = it }, label = "Topic", minLines = 2, modifier = Modifier.fillMaxWidth())
            Text("Mode", fontWeight = FontWeight.Bold)
            MEETING_MODES.forEach { (id, label) ->
                Row(Modifier.fillMaxWidth().clickable { mode = id }, verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(mode == id, onClick = { mode = id })
                    Text(label)
                }
            }
            Text("Who attends", fontWeight = FontWeight.Bold)
            agents.forEach { a ->
                val on = a.id in picked
                Row(Modifier.fillMaxWidth().clickable { if (on) picked.remove(a.id) else picked.add(a.id) }, verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(on, onCheckedChange = { if (on) picked.remove(a.id) else picked.add(a.id) })
                    Text(a.name + (if (a.id == ws.lead) " (lead)" else "") + (if (on) "  #${picked.indexOf(a.id) + 1}" else ""))
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Rounds", fontWeight = FontWeight.Bold)
                OutlineButton(onClick = { if (rounds > 1) rounds-- }) { Text("−") }
                Text("$rounds")
                OutlineButton(onClick = { if (rounds < 10) rounds++ }) { Text("+") }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
        Box(Modifier.fillMaxWidth().padding(16.dp)) {
            PrimaryButton(
                enabled = !busy && topic.isNotBlank() && picked.isNotEmpty(),
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    busy = true
                    error = null
                    scope.launch {
                        runCatching {
                            val limits = JSONObject(defaults.toString()).put("maxRounds", rounds)
                            val leadModerates = limits.remove("leadModerates")
                            val body = JSONObject().put("topic", topic.trim()).put("mode", mode).put("participants", JSONArray(picked.toList()))
                                .put("channel", channel).put("leadModerates", leadModerates).put("limits", limits)
                            val id = JSONObject(api.post("api/workspaces/${enc(ws.id)}/meetings", body)).getString("id")
                            api.post("api/meetings/${enc(id)}/start")
                            id
                        }.onSuccess { nav.replace(Screen.MeetingRoom(ws, it)) }.onFailure { error = it.message }
                        busy = false
                    }
                },
            ) { Text(if (busy) "Starting…" else "Start meeting") }
        }
    }
}
