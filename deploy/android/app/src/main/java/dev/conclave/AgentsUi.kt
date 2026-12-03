@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package dev.conclave

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun AgentsPage(api: Api, nav: Nav, workspaces: List<Workspace>, selected: String?, foreground: Boolean) {
    val directory = workData(nav, api) { Parse.agents(api.get("api/agents")) }
    var query by remember { mutableStateOf("") }
    var adding by remember(selected) { mutableStateOf(false) }
    val agents = directory.value.orEmpty()
    val current = selected ?: agents.firstOrNull()?.id
    Row(Modifier.fillMaxSize()) {
        WorkNav("Agents", "New agent", { adding = true }) {
            WebField(query, { query = it }, placeholder = { Text("Name, role, CLI") },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).semantics { contentDescription = "Find an agent" },
                singleLine = true, height = Web.smallButtonHeight)
            LazyColumn(Modifier.weight(1f)) {
                items(agents.filter { "${it.name} ${it.role} ${it.cli}".contains(query, ignoreCase = true) }, key = { it.id }) { a ->
                    WorkNavItem(a.name, listOf(a.role, a.cli).filter(String::isNotEmpty).joinToString(" · "), !adding && a.id == current,
                        { adding = false; nav.push(Screen.AgentDetail(a.id)) }) { ChatAvatar(api, a.id, a.name, "agent", a.avatar, shape = Web.panel) }
                }
            }
            Box(Modifier.padding(horizontal = 16.dp)) { AgentBackup(api, nav, directory::reload) }
        }
        WorkColumn(Modifier.weight(1f).fillMaxHeight()) {
            WorkResult(directory) {
                if (adding || (current == null && agents.isEmpty())) {
                    NewAgent(api, nav, { adding = false }) {
                        adding = false
                        directory.reload()
                        nav.push(Screen.AgentDetail(it))
                    }
                } else if (current != null) key(current) {
                    AgentDetailPage(api, nav, workspaces, current, foreground, directory::reload)
                }
            }
        }
    }
}

@Composable
private fun AgentBackup(api: Api, nav: Nav, reload: () -> Unit) {
    val resolver = LocalContext.current.contentResolver
    var importUri by remember { mutableStateOf<android.net.Uri?>(null) }
    var exportUri by remember { mutableStateOf<android.net.Uri?>(null) }
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { exportUri = it }
    val importPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { importUri = it }
    WithWorkActions(nav) { state, run ->
        LaunchedEffect(importUri, exportUri) {
            val input = importUri
            val output = exportUri
            if (input != null) {
                importUri = null
                run {
                    val body = withContext(Dispatchers.IO) {
                        val text = requireNotNull(resolver.openInputStream(input)).bufferedReader().use { reader ->
                            val limited = StringBuilder()
                            val buffer = CharArray(8192)
                            while (true) {
                                val read = reader.read(buffer)
                                if (read < 0) break
                                check(limited.length + read <= 60 * 1024 * 1024) { "That file is too large." }
                                limited.append(buffer, 0, read)
                            }
                            limited.toString()
                        }
                        val parsed = try { JSONObject(text) }
                        catch (_: org.json.JSONException) { error("That file is not an agents backup.") }
                        parsed.optJSONObject("data") ?: parsed
                    }
                    api.post("api/agents/backup", body)
                    state.status = "Imported. Existing files were kept."
                    reload()
                }
            } else if (output != null) {
                exportUri = null
                run {
                    api.download("api/agents/backup") { requireNotNull(resolver.openOutputStream(output, "wt")) }
                    state.status = "Backup saved. You can import it from Agents."
                }
            }
        }
        Actions {
            QuietButton({ export.launch("conclave-agents.json") }, enabled = !state.busy) { Text("Back up agents", color = Color.White) }
            QuietButton({ importPicker.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) }, enabled = !state.busy) {
                Text("Import", color = Color.White)
            }
        }
    }
}

@Composable
private fun roleCatalog(api: Api, nav: Nav) = workData(nav, api) {
    JSONObject(api.get("api/roles")).rows("roles")
}

@Composable
private fun NewAgent(api: Api, nav: Nav, cancel: () -> Unit, created: (String) -> Unit) {
    val clis = workData(nav, api) { api.get("api/clis").rows() }
    val endpoints = workData(nav, api) { api.get("api/model-endpoints").rows() }
    val zen = workData(nav, api) {
        JSONObject(api.get("api/model-endpoints/opencode-zen/models")).optJSONArray("models").strings()
    }
    val tiers = teamChoices(clis.value.orEmpty(), endpoints.value.orEmpty(), zen.value.orEmpty())
    var tier by remember { mutableStateOf("subscription") }
    val chain = if (tier == "subscription") emptyList() else tiers[tier].orEmpty()
    val roles = roleCatalog(api, nav)
    var cli by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var role by remember { mutableStateOf("") }
    var roleId by remember { mutableStateOf("") }
    val options = clis.value?.filter { it.optString("kind") == "agent" && it.optBoolean("installed") }
        ?.map { it.id() to it.optString("label", it.id()) }?.ifEmpty { listOf("claude" to "Claude Code") }.orEmpty()
    val chosenCli = cli.ifEmpty { options.firstOrNull()?.first.orEmpty() }
    WorkBox {
        Section("New agent")
        WorkField("Name", name) { name = it.take(40) }
        WorkResult(roles) { list ->
            Choice("Role", roleId, listOf("" to "My own (no starter skills)") + list.map { it.id() to it.optString("label") }) { roleId = it }
            list.find { it.id() == roleId }?.let { Meta(it.optString("does")) }
        }
        WorkField(if (roleId.isEmpty()) "Role text" else "Role text (optional)", role,
            hint = if (roleId.isEmpty()) "Developer: writes and tests code" else "Empty: the text of the role above") { role = it.take(200) }
        WithWorkActions(nav) { state, run ->
            val tiersAvailable = listOf("subscription" to "Subscription", "free" to "Free", "local" to "Local")
                .filter { (id) -> id == "subscription" || tiers[id].orEmpty().isNotEmpty() }
            if (tiersAvailable.size > 1) Choice("Tier", tier, tiersAvailable, enabled = !state.busy) { tier = it }
            if (tier == "free") Meta("Free-tier agents are workers only and never run in sensitive workspaces.")
            if (tier == "subscription") WorkResult(clis) {
                Choice("Coding agent", chosenCli, options, enabled = !state.busy) { cli = it }
            }
            val ready = if (tier == "subscription") chosenCli.isNotEmpty() else chain.isNotEmpty()
            Actions {
                WorkButton(if (state.busy) "Creating…" else "Create", true, name.isNotBlank() && ready && !state.busy) {
                    run {
                        val body = json("name" to name.trim(), "role" to role.trim(), "preferredCli" to (chain.firstOrNull()?.optString("cli") ?: chosenCli),
                            "avatar" to "${api.deviceText("avatarStyle") ?: avatarStyles.first()}:${name.trim()}")
                        if (roleId.isNotEmpty()) body.put("roleId", roleId)
                        if (chain.isNotEmpty()) {
                            body.put("preferredModel", chain.first().optString("model"))
                            body.put("cliChain", JSONArray(chain))
                            body.put("tier", if (tier == "local") "local" else "premium")
                        }
                        created(JSONObject(api.post("api/agents", body)).id())
                    }
                }
                WorkButton("Cancel", enabled = !state.busy, click = cancel)
            }
        }
    }
}

private val agentTabs = listOf("Profile", "Appearance", "Personality", "Memory", "Skills", "Sessions", "Goals", "Usage")

@Composable
private fun AgentDetailPage(api: Api, nav: Nav, workspaces: List<Workspace>, id: String, foreground: Boolean, changed: () -> Unit) {
    val base = "api/agents/${enc(id)}"
    val detail = workData(nav, api, id) { JSONObject(api.get(base)) }
    var tab by remember(id) { mutableStateOf("Profile") }
    WorkResult(detail) { agent ->
        val name = agent.optString("name", id)
        WithWorkActions(nav) { state, run ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.semantics { contentDescription = "Change ${name}'s avatar and background" }
                    .clickable(role = Role.Button) { tab = "Appearance" }) {
                    ChatAvatar(api, id, name, "agent", agent.optString("avatar"), 64.dp, Web.panel)
                    Text("✎", Modifier.align(Alignment.BottomEnd).background(Web.accent, androidx.compose.foundation.shape.CircleShape)
                        .border(2.dp, Web.surface, androidx.compose.foundation.shape.CircleShape).padding(horizontal = 5.dp)
                        .clearAndSetSemantics {}, color = Web.accentInk, style = MaterialTheme.typography.labelSmall)
                }
                Column(Modifier.weight(1f)) {
                    Head(name)
                    Text(agent.optString("role"), color = Web.muted)
                    val mine = workspaces.filter { id in it.agents }
                    if (mine.isEmpty()) Meta("In no workspace yet.")
                    else Actions {
                        mine.forEach { ws ->
                            Text((if (ws.lead == id) "Lead of " else "In ") + ws.name,
                                Modifier.padding(top = 4.dp).border(Web.stroke, Web.border, Web.panel)
                                    .clickable { nav.push(Screen.Space(ws)) }.padding(horizontal = 10.dp, vertical = 2.dp),
                                style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                Actions {
                    WorkButton("Give a goal") { tab = "Goals" }
                    WorkButton(if (state.busy) "Starting…" else "Start session", primary = true, enabled = !state.busy) {
                        run { api.post("$base/sessions"); nav.push(Screen.Global(Destination.Sessions)) }
                    }
                }
            }
        }
        Meta("Give a goal to assign work, or start a session to work with the agent directly.")
        WorkTabs(agentTabs, tab) { tab = it }
        key(tab) {
            if (tab == "Appearance") AgentAppearance(api, nav, base, agent, foreground) { detail.reload(); changed() }
            else BoxWithConstraints {
                val body: @Composable () -> Unit = {
                    when (tab) {
                        "Profile" -> AgentProfile(api, nav, base, agent) { detail.reload(); changed() }
                        "Personality" -> AgentPersonality(api, nav, base, name)
                        "Memory" -> AgentMemory(api, nav, base, empty = "$name remembers nothing yet.", editable = true)
                        "Skills" -> AgentSkillLibrary(api, nav, Agent(id, name, agent.optString("role"), agent.optString("preferredCli")))
                        "Sessions" -> AgentSessionHistory(api, nav, agent)
                        "Goals" -> AgentGoals(api, nav, base, workspaces)
                        "Usage" -> AgentUsage(api, nav, base)
                    }
                }
                if (maxWidth >= 650.dp) Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                    Column(Modifier.weight(2f), verticalArrangement = Arrangement.spacedBy(12.dp)) { body() }
                    Column(Modifier.weight(1f)) { CliChain(api, nav, agent) }
                } else Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    body()
                    CliChain(api, nav, agent)
                }
            }
        }
    }
}

internal fun agentIdentity(a: JSONObject): Array<Pair<String, String>> = arrayOf(
    "Role" to a.optString("role"),
    "Coding agent" to listOfNotNull(a.str("preferredCli"), a.str("preferredModel")).joinToString(" · "),
    "Computer" to (a.str("host")?.takeUnless { it == "local" } ?: "This computer"),
)

@Composable
private fun AgentProfile(api: Api, nav: Nav, base: String, a: JSONObject, saved: () -> Unit) {
    WorkBox { Facts(*agentIdentity(a), "Tier" to a.optString("tier")) }
    val roles = roleCatalog(api, nav)
    var role by remember(a.str("roleId")) { mutableStateOf(a.optString("roleId")) }
    WorkBox {
        Section("Starter role")
        Meta("A role brings a personality and skills. Applying one adds what is missing and replaces nothing.")
        WorkResult(roles) { list ->
            Choice("Role", role, listOf("" to "None") + list.map { it.id() to it.optString("label") },
                modifier = Modifier.fillMaxWidth()) { role = it }
            list.find { it.id() == role }?.let {
                Facts("Does" to it.optString("does"), "Needs" to it.optString("needs"), "Produces" to it.optString("produces"),
                    "Done means" to it.optString("done"), "Skills" to it.optJSONArray("skills").strings().joinToString(", "))
            }
        }
        WithWorkActions(nav) { state, run ->
            WorkButton(if (state.busy) "Applying…" else "Apply role", true, role.isNotEmpty() && !state.busy) {
                run {
                    val result = JSONObject(api.post("$base/role", json("roleId" to role)))
                    val skills = result.optJSONArray("skills").strings().size
                    val kept = result.optJSONArray("kept").strings().size
                    val soul = result.optBoolean("soul")
                    state.status = "Added $skills skills" + (if (soul) " and a personality." else ".") +
                        (if (kept > 0) " Kept $kept skills already here." else "") +
                        (if (soul) "" else " Kept the personality.") + " New sessions use it."
                    saved()
                }
            }
        }
    }
    val endpoints = workData(nav, api) { api.get("api/model-endpoints").rows().associateBy { it.id() } }
    val isFreeTier = endpoints.value?.let { isFreeTierAgentJson(a, it) } == true
    WorkBox {
        Section("Personal assistant")
        WithWorkActions(nav) { state, run ->
            CheckLabel("Reads across workspaces and sets reminders", a.optJSONObject("permissions")?.optBoolean("assistant") == true, !state.busy && !isFreeTier) {
                run { api.patch(base, json("permissions" to json("assistant" to it))); state.status = "Saved."; saved() }
            }
            if (isFreeTier) Meta("Free-tier agents are workers only and cannot be a personal assistant.")
            else Meta("Sees chat, direct messages with agents, and tasks of every workspace except those with sensitive data. It cannot write in other workspaces. Reminders arrive in its direct message with you.")
        }
    }
}

@Composable
private fun CliChain(api: Api, nav: Nav, a: JSONObject) {
    val usage = workData(nav, api) { api.get("api/agents/usage").rows() }
    WorkBox {
        Text("Coding agents, in order", style = MaterialTheme.typography.titleSmall)
        Meta("When one runs low on quota, new work moves to the next.")
        val chain = a.rows("cliChain").ifEmpty { listOf(json("cli" to a.optString("preferredCli"))) }
        chain.forEachIndexed { index, c ->
            val cli = c.optString("cli")
            val reading = usage.value.orEmpty().firstOrNull {
                val source = it.optString("source")
                source == cli || source.startsWith("$cli:")
            }
            val pct = reading?.str("remainingPct")?.toDoubleOrNull()
            HorizontalDivider(color = Web.border)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text((index + 1).toString(), Modifier.background(Web.surface2, Web.panel).padding(horizontal = 4.dp),
                    color = Web.muted, style = MaterialTheme.typography.labelSmall)
                Text(listOfNotNull(cli, c.str("model")).joinToString(" · "), Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall, fontFamily = Web.mono)
                Text(pct?.let { "${kotlin.math.round(it).toInt()}% left" } ?: "no reading",
                    color = if (pct == null) Web.muted else Web.ok, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

internal fun defaultOffice(id: String) = "office-" + ((id.hashCode().toUInt() % 10u).toInt() + 1).toString().padStart(2, '0')

@Composable
internal fun OfficeImage(api: Api, name: String, modifier: Modifier) {
    val key = "${api.baseUrl}/backgrounds/$name.webp"
    val image by produceState(api.avatars.get(key), key) {
        if (value == null) {
            try {
                val bytes = api.asset("backgrounds/$name.webp", 2 * 1024 * 1024)
                value = withContext(Dispatchers.Default) { scaledBitmap(bytes, 420) }.also { api.avatars.put(key, it) }
            } catch (err: kotlinx.coroutines.CancellationException) { throw err }
            catch (_: Exception) { }
        }
    }
    Box(modifier.background(Web.surface2)) {
        image?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
    }
}

@Composable
private fun AgentAppearance(api: Api, nav: Nav, base: String, a: JSONObject, foreground: Boolean, saved: () -> Unit) {
    val id = a.id()
    val name = a.optString("name")
    val avatar = a.optString("avatar")
    val originalStyle = avatar.substringBefore(':').takeIf { it in avatarStyles } ?: avatarStyles.first()
    val originalSeed = avatar.substringAfter(':', "").takeIf { avatar.substringBefore(':') in avatarStyles && it.isNotEmpty() } ?: name
    val originalBg = a.str("background") ?: defaultOffice(id)
    val offices = (1..10).map { "office-" + it.toString().padStart(2, '0') }
    var kind by remember { mutableStateOf(if (avatar.startsWith("character:")) "Character" else "DiceBear") }
    var style by remember(avatar) { mutableStateOf(originalStyle) }
    var seed by remember(avatar) { mutableStateOf(originalSeed) }
    var background by remember(originalBg) { mutableStateOf(originalBg) }
    var more by remember { mutableIntStateOf(0) }
    val changed = style != originalStyle || seed != originalSeed || background != originalBg
    Column(Modifier.selectableGroup()) {
        Strong("Avatar type")
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            listOf("DiceBear", "Character").forEach { option ->
                Row(Modifier.heightIn(min = Web.selectHeight)
                    .selectable(kind == option, role = Role.RadioButton) { kind = option },
                    verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(kind == option, onClick = null, modifier = Modifier.padding(end = 6.dp))
                    Text(option)
                }
            }
        }
    }
    if (kind == "Character") {
        CharacterMaker(api, nav, id, name, avatar, foreground, saved)
        return
    }
    val options: @Composable () -> Unit = {
        Section("Avatar style")
        Actions {
            avatarStyles.forEach { option ->
                val label = option.replace('-', ' ').replaceFirstChar { it.uppercase() }
                AppearancePick(label, style == option, { style = option }) {
                    ChatAvatar(api, id, name, "agent", "$option:$seed", 56.dp)
                    Meta(label)
                }
            }
        }
        Section("Pick a face")
        Actions {
            (listOf(originalSeed, name, id) + (1..(3 + more * 6)).map { name + it }).distinct().forEachIndexed { i, option ->
                AppearancePick("Face ${i + 1}", seed == option, { seed = option }) {
                    ChatAvatar(api, id, name, "agent", "$style:$option", 56.dp)
                }
            }
            WorkButton("More faces") { more++ }
        }
        Section("Meeting background")
        Actions {
            offices.forEach { office ->
                AppearancePick("Office " + office.takeLast(2), background == office, { background = office }) {
                    OfficeImage(api, office, Modifier.size(90.dp, 54.dp))
                }
            }
        }
    }
    val preview: @Composable () -> Unit = {
        WorkBox {
            Section("Preview in a meeting")
            Box(Modifier.fillMaxWidth().height(158.dp), contentAlignment = Alignment.Center) {
                OfficeImage(api, background, Modifier.matchParentSize())
                Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = .32f)))
                ChatAvatar(api, id, name, "agent", "$style:$seed", 110.dp)
                Text("$name · Working", Modifier.align(Alignment.BottomStart).padding(8.dp), color = Color.White)
            }
            Meta("The photo is dimmed so the name and status stay readable.")
            WithWorkActions(nav) { state, run ->
                Actions {
                    WorkButton("Save", true, (changed || avatar.startsWith("character:")) && !state.busy) {
                        run {
                            api.patch(base, json("avatar" to "$style:$seed", "background" to background))
                            state.status = "Saved."
                            saved()
                        }
                    }
                    WorkButton("Undo changes", enabled = changed && !state.busy) {
                        style = originalStyle; seed = originalSeed; background = originalBg
                    }
                }
            }
        }
    }
    BoxWithConstraints {
        if (maxWidth >= 650.dp) Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
            Column(Modifier.weight(2f), verticalArrangement = Arrangement.spacedBy(8.dp)) { options() }
            Column(Modifier.weight(1f)) { preview() }
        } else Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { options(); preview() }
    }
}

@Composable
private fun AppearancePick(label: String, selected: Boolean, click: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.border(1.dp, if (selected) Web.accent else Web.border, Web.row)
        .semantics { contentDescription = label }
        .clickable(role = Role.RadioButton, onClick = click).padding(5.dp),
        horizontalAlignment = Alignment.CenterHorizontally, content = content)
}

@Composable
private fun AgentPersonality(api: Api, nav: Nav, base: String, name: String) {
    val soul = workData(nav, api, base) { JSONObject(api.get("$base/soul")).optString("text") }
    WorkResult(soul) { current ->
        var text by remember(current) { mutableStateOf(current) }
        WorkBox {
            Meta("How $name talks and works. Read at the start of every session.")
            WorkField("Personality", text, lines = 12) { text = it.take(10_000) }
            WithWorkActions(nav) { state, run ->
                WorkButton(if (state.busy) "Saving…" else "Save", true, !state.busy) {
                    run { api.put("$base/soul", json("text" to text)); state.status = "Saved. New sessions use this personality." }
                }
            }
        }
    }
}

@Composable
internal fun AgentMemory(api: Api, nav: Nav, base: String, target: String = "memory", caseName: String? = null,
                         empty: String = "Nothing yet.", editable: Boolean = false) {
    val memory = workData(nav, api, base, target, caseName) {
        JSONObject(api.get("$base/memory?target=$target" + if (caseName == null) "" else "&caseName=${enc(caseName)}"))
    }
    WorkResult(memory) { value ->
        Meta("${value.optInt("used")} of ${value.optInt("cap")} characters")
        if (editable) LinearProgressIndicator(progress = { (value.optInt("used").toFloat() / value.optInt("cap").coerceAtLeast(1)).coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth())
        WithWorkActions(nav, showFeedback = false) { state, run ->
            if (state.busy) Meta("Removing…")
            WorkFeedback(state)
            val entries = value.rows("entries")
            if (entries.isEmpty()) Meta(empty)
            entries.forEachIndexed { index, item -> key(index, item.optString("text")) {
                var remove by remember { mutableStateOf(false) }
                val text = item.optString("text")
                WorkBox {
                    Text(text)
                    if (editable) {
                        val origin = item.optJSONObject("provenance")
                        val note = if (origin != null) listOfNotNull(origin.str("writer"),
                            origin.optLong("at").takeIf { it > 0 }?.let(::ago)).joinToString(" · ") else item.str("provenance").orEmpty()
                        if (note.isNotEmpty()) Meta(note)
                        WorkButton("Remove", enabled = !state.busy) { remove = true }
                        if (remove) ConfirmWork("Remove this memory?", "Remove", { remove = false }) {
                            run {
                                api.post("$base/memory", json("target" to target, "op" to "remove", "match" to text))
                                state.status = "Memory removed."
                                memory.reload()
                            }
                        }
                    }
                }
            } }
        }
    }
}

@Composable
private fun AgentSessionHistory(api: Api, nav: Nav, a: JSONObject) {
    val sessions = a.rows("sessions")
    if (sessions.isEmpty()) Meta("No sessions yet.")
    WithWorkActions(nav) { state, run ->
        sessions.forEach { s ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Strong(s.optString("sessionName", s.optString("sessionId")))
                    Meta(listOfNotNull(s.str("caseName"), s.optLong("startedAt").takeIf { it > 0 }?.let(::ago),
                        s.str("goal")?.let { "goal: $it" }).joinToString(" · "))
                }
                if (s.optBoolean("live")) WorkButton("Terminal", enabled = !state.busy) {
                    run { api.openSession(s.optString("sessionId"), nav) }
                }
            }
            HorizontalDivider()
        }
    }
}

@Composable
private fun AgentGoals(api: Api, nav: Nav, base: String, workspaces: List<Workspace>) {
    var workspace by remember { mutableStateOf("") }
    var goal by remember { mutableStateOf("") }
    var finish by remember { mutableStateOf("") }
    WorkBox {
        Choice("Workspace", workspace, listOf("" to "Its default") + workspaces.map { it.caseName to it.name }) { workspace = it }
        WorkField("Goal", goal, 4) { goal = it }
        WorkField("Finish line (optional)", finish) { finish = it }
        WithWorkActions(nav) { state, run ->
            fun start(withGoal: Boolean) = run {
                val body = json()
                if (workspace.isNotEmpty()) body.put("caseName", workspace)
                if (withGoal) {
                    body.put("goal", goal.trim())
                    if (finish.isNotBlank()) body.put("finishLine", finish.trim())
                }
                api.post("$base/sessions", body)
                state.status = if (withGoal) "Started. It works until the finish line or the deadline." else "Session started."
            }
            Actions {
                if (state.busy) Meta("Starting…")
                WorkButton("Give the goal", true, goal.isNotBlank() && !state.busy) { start(true) }
                WorkButton("Start a session without a goal", enabled = !state.busy) { start(false) }
            }
        }
    }
}

@Composable
private fun AgentUsage(api: Api, nav: Nav, base: String) {
    val data = workData(nav, api, base) { JSONObject(api.get("$base/insights")) }
    WorkResult(data) { v ->
        fun count(section: String, field: String) = v.optJSONObject(section)?.optInt(field) ?: 0
        val last = v.optJSONObject("reviews")?.optLong("lastAt") ?: 0
        Facts(
            "Sessions" to "${count("sessions", "total")} (${count("sessions", "live")} live)",
            "Tokens" to "%,d in · %,d out".format(v.optLong("inputTokens"), v.optLong("outputTokens")),
            "Cost" to "\$%.2f".format(v.optDouble("totalCost", 0.0)),
            "Tasks given" to "${count("tasks", "given")} · done ${count("tasks", "done")} · failed ${count("tasks", "failed")}",
            "Skills" to "${count("skills", "active")} active · ${count("skills", "draft")} waiting",
            "Reviews" to count("reviews", "total").toString() + if (last > 0) " · last ${ago(last)}" else "",
        )
    }
}
