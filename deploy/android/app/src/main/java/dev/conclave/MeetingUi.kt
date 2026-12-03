package dev.conclave

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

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
