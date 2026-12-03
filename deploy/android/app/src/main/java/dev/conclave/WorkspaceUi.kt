package dev.conclave

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.Normalizer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal fun json(vararg fields: Pair<String, Any?>) = JSONObject().apply {
    for ((key, value) in fields) put(key, value ?: JSONObject.NULL)
}

internal suspend fun <T> apiAttempt(nav: Nav, onError: (String) -> Unit, request: suspend () -> T): T? =
    try { request() } catch (e: CancellationException) { throw e }
    catch (_: Unauthorized) { nav.signedOut(); null }
    catch (e: Exception) { onError(e.message ?: "Request failed"); null }

@Composable
internal fun Choice(label: String, value: String, options: List<Pair<String, String>>, enabled: Boolean = true,
                    optionEnabled: (String) -> Boolean = { true }, modifier: Modifier = Modifier, pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier, propagateMinConstraints = true) {
        SelectBox(label, options.firstOrNull { it.first == value }?.second ?: value, { open = true }, enabled = enabled)
        WebMenu(open, { open = false }) {
            options.forEach { (id, title) ->
                WebMenuItem({ Text(title) }, { open = false; pick(id) }, enabled = enabled && optionEnabled(id))
            }
        }
    }
}

@Composable
internal fun CheckLabel(label: String, checked: Boolean, enabled: Boolean = true, change: (Boolean) -> Unit) {
    Row(Modifier.heightIn(min = Web.rowHeight).toggleable(checked, enabled = enabled, role = Role.Checkbox, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked, onCheckedChange = null, enabled = enabled, modifier = Modifier.padding(end = 10.dp))
        Text(label)
    }
}

@Composable
private fun WorkspaceCard(title: String, content: @Composable ColumnScope.() -> Unit) {
    Surface(shape = Web.panel, border = BorderStroke(1.dp, Web.border)) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            content()
        }
    }
}

@Composable
private fun AgentPicker(agents: List<Agent>, team: List<String>, lead: String, change: (List<String>) -> Unit) {
    if (agents.isEmpty()) Text("No agents yet. Create them on the Agents page or in setup.", color = Web.muted)
    else Text("Agents in this workspace", style = MaterialTheme.typography.titleMedium)
    agents.forEach { a ->
        CheckLabel("${a.name} · ${a.role.ifEmpty { a.cli }}", a.id in team, a.id != lead) { on ->
            change(if (on) team + a.id else team - a.id)
        }
    }
}

internal fun caseSlug(name: String): String =
    Normalizer.normalize(name, Normalizer.Form.NFKD).replace(Regex("[^a-zA-Z0-9_-]+"), "-")
        .trim('-').take(60).ifEmpty { "workspace" }

@Composable
private fun FolderPicker(api: Api, nav: Nav, start: String, close: () -> Unit, pick: (String) -> Unit) {
    var path by remember { mutableStateOf(start) }
    var folder by remember { mutableStateOf<JSONObject?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(path) {
        error = null
        val next = apiAttempt(nav, { error = it }) {
            val query = if (path.isBlank()) "" else "?path=${enc(path)}"
            JSONObject(api.get("api/filesystem/browse$query"))
        }
        if (next != null) folder = next
    }
    AlertDialog(onDismissRequest = close, title = { Text("Choose a folder") }, text = {
        Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                val parent = folder?.str("parent")
                QuietButton({ parent?.let { path = it } }, enabled = parent != null) { Text("↑ Up") }
                Text(folder?.optString("path") ?: "Loading…", fontFamily = Web.mono)
            }
            error?.let { ErrorBanner(it) }
            val dirs = folder?.optJSONArray("entries").objects { it }.filter { it.optString("type") == "directory" }
            if (folder != null && dirs.isEmpty()) Text("No folders inside.", color = Web.muted)
            LazyColumn(Modifier.heightIn(max = 280.dp)) {
                items(dirs, key = { it.optString("path") }) { dir ->
                    QuietButton({ path = dir.getString("path") }) { Text("📁 ${dir.optString("name")}") }
                }
            }
        }
    }, confirmButton = {
        PrimaryButton({ folder?.let { pick(it.getString("path")) } }, enabled = folder != null) { Text("Use this folder") }
    }, dismissButton = { QuietButton(close) { Text("Cancel") } })
}

@Composable
internal fun NewWorkspaceScreen(api: Api, nav: Nav, onCreated: (Workspace) -> Unit, inHome: Boolean = false) {
    if (inHome) NewWorkspaceForm(api, nav, onCreated, cancel = null)
    else Page("New workspace") { NewWorkspaceForm(api, nav, onCreated, nav::pop) }
}

@Composable
private fun NewWorkspaceForm(api: Api, nav: Nav, onCreated: (Workspace) -> Unit, cancel: (() -> Unit)?) {
    val scope = rememberCoroutineScope()
    var agents by remember { mutableStateOf<List<Agent>?>(null) }
    var endpointsById by remember { mutableStateOf<Map<String, JSONObject>>(emptyMap()) }
    var cases by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var team by remember { mutableStateOf<List<String>>(emptyList()) }
    var lead by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var logo by remember { mutableStateOf<WorkspaceLogo>(WorkspaceLogo.Initials) }
    var readingLogo by remember { mutableStateOf(false) }
    var path by remember { mutableStateOf("") }
    var existing by remember { mutableStateOf(false) }
    val preparedFolders = remember { mutableMapOf<Pair<String, String?>, String>() }
    var browsing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(api) {
        apiAttempt(nav, { error = it }) {
            val people = Parse.agents(api.get("api/agents"))
            val endpoints = api.get("api/model-endpoints").rows().associateBy { it.id() }
            cases = JSONArray(api.get("api/cases")).objects { it }
            val nodes = JSONObject(api.get("api/org")).optJSONObject("nodes")
            lead = (people.filterNot { isFreeTierAgent(it, endpoints) }.firstOrNull {
                val n = nodes?.optJSONObject(it.id)
                n != null && n.optString("reportsTo") == "human" && (n.optJSONArray("canDelegateTo")?.length() ?: 0) > 0
            } ?: people.firstOrNull { !isFreeTierAgent(it, endpoints) })?.id.orEmpty()
            endpointsById = endpoints
            team = people.map { it.id }
            agents = people
        }
    }
    val folder = path.trim().trimEnd('/').ifEmpty { if (path.trim() == "/") "/" else "" }
    val known = cases.firstOrNull { it.optString("path") == folder }
    val people = agents
    if (cancel == null) Text("New workspace", style = MaterialTheme.typography.titleLarge)
    error?.let { ErrorBanner(it) }
    if (people == null) {
        if (error == null) Text("Loading…")
        cancel?.let { QuietButton(it) { Text("Cancel") } }
        return
    }
    WebField(name, { name = it.take(60) }, label = "Name", placeholder = { Text("e.g. Shop app") },
        singleLine = true, modifier = Modifier.fillMaxWidth())
    WorkspaceLogoPicker(api, Workspace("", name, null, emptyList(), false, logo = logo),
        busy || readingLogo, { readingLogo = it }) { logo = it }
    Text("Main folder", style = MaterialTheme.typography.titleMedium)
    Row(verticalAlignment = Alignment.CenterVertically) {
        RadioButton(!existing, { existing = false }); Text("A new folder", Modifier.clickable { existing = false })
        RadioButton(existing, { existing = true }); Text("A folder you already have", Modifier.clickable { existing = true })
    }
    if (!existing) Text("Created as ${caseSlug(name.trim())} in your cases folder.", color = Web.muted)
    else {
        Row(verticalAlignment = Alignment.CenterVertically) {
            WebField(path, { path = it }, label = "Folder",
                placeholder = { Text("/home/you/projects/shop-app") }, singleLine = true, modifier = Modifier.weight(1f))
            QuietButton({ browsing = true }) { Text("Browse…") }
        }
        known?.let { Text("Already a case: ${it.optString("name")}.", color = Web.muted) }
        if (cases.isNotEmpty()) Choice("Your cases", known?.optString("path").orEmpty(),
            cases.map { it.optString("path") to it.optString("name") }) { path = it }
    }
    val freeById = people.associate { it.id to isFreeTierAgent(it, endpointsById) }
    Choice("Workspace lead", lead, listOf("" to "No lead yet") + people.map {
        it.id to (it.name + if (freeById[it.id] == true) " (workers only)" else "")
    }, optionEnabled = { id -> id.isEmpty() || freeById[id] != true }) {
        lead = it
        if (it.isNotEmpty()) team = (listOf(it) + team).distinct()
    }
    Text("The lead reports to you, runs meetings and hands work to the others.", color = Web.muted)
    AgentPicker(people, team, lead) { team = it }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        cancel?.let { QuietButton(it, enabled = !busy) { Text("Cancel") } }
        PrimaryButton({
            val wsName = name.trim()
            val selectedTeam = team
            val selectedLead = lead
            val selectedLogo = logo
            val useExisting = existing
            busy = true
            error = null
            scope.launch {
                val created = apiAttempt(nav, { error = it }) {
                    val slug = caseSlug(wsName)
                    val folderKey = slug to folder.takeIf { useExisting }
                    val caseName = if (useExisting && known != null) known.getString("name")
                    else preparedFolders[folderKey] ?: run {
                        val body = json("name" to slug)
                        if (useExisting) body.put("path", folder)
                        val route = if (useExisting) "api/cases/link" else "api/cases"
                        val result = JSONObject(api.post(route, body)).getJSONObject("case")
                        cases = cases + result
                        result.getString("name").also { preparedFolders[folderKey] = it }
                    }
                    val body = json("name" to wsName, "caseName" to caseName, "agents" to JSONArray(selectedTeam))
                    if (selectedLead.isNotEmpty()) body.put("lead", selectedLead)
                    if (selectedLogo != WorkspaceLogo.Initials) body.put("logo", selectedLogo.input())
                    Parse.workspace(JSONObject(api.post("api/workspaces", body)))
                }
                busy = false
                if (created != null) onCreated(created)
            }
        }, enabled = !busy && !readingLogo && name.isNotBlank() && (!existing || folder.isNotEmpty())) {
            Text(if (busy) "Creating…" else "Create workspace")
        }
    }
    if (browsing) FolderPicker(api, nav, folder, { browsing = false }) { path = it; browsing = false }
}

private val folderAccess = listOf("read" to "Read only", "edit" to "Editable")

@Composable
internal fun WorkspaceSettingsPage(api: Api, nav: Nav, ws: Workspace, onChange: () -> Unit,
                                   onLogoChange: (WorkspaceLogo) -> Unit, onDeleted: () -> Unit) {
    val scope = rememberCoroutineScope()
    val base = "api/workspaces/${enc(ws.id)}"
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var logoDraft by remember(base) { mutableStateOf<WorkspaceLogo?>(null) }
    var readingLogo by remember(base) { mutableStateOf(false) }
    var people by remember { mutableStateOf<List<Agent>>(emptyList()) }
    var endpointsById by remember { mutableStateOf<Map<String, JSONObject>>(emptyMap()) }
    var mainFolder by remember { mutableStateOf(ws.caseName) }
    var error by remember { mutableStateOf<String?>(null) }
    var status by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var editTeam by remember { mutableStateOf(false) }
    var addFolder by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf(false) }
    var path by remember { mutableStateOf("") }
    var access by remember { mutableStateOf("read") }

    LaunchedEffect(base) {
        apiAttempt(nav, { error = it }) {
            val workspace = JSONObject(api.get(base))
            people = Parse.agents(api.get("api/agents"))
            endpointsById = api.get("api/model-endpoints").rows().associateBy { it.id() }
            mainFolder = JSONArray(api.get("api/cases")).objects { it }
                .firstOrNull { it.optString("name") == workspace.optString("caseName") }
                ?.optString("path") ?: workspace.optString("caseName")
            data = workspace
        }
    }
    fun save(body: JSONObject, message: String, done: () -> Unit = {}) {
        if (busy) return
        busy = true
        error = null
        status = null
        scope.launch {
            apiAttempt(nav, { error = it }) { JSONObject(api.put(base, body)) }?.let {
                data = it
                status = message
                onChange()
                done()
            }
            busy = false
        }
    }

    WorkspaceSettingsLayout {
        val current = data
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Workspace settings", Modifier.semantics { heading() }, style = webText(26, FontWeight.Bold, 36))
            if (current != null) {
                val host = current.optString("host", "local").let { if (it == "local") "this computer" else it }
                Text("${current.optString("name")} · site: $host (every agent and folder of this workspace lives there)",
                    color = Web.muted, style = webText(15, line = 19))
            }
        }
        error?.let { ErrorBanner(it) }
        status?.let { Text(it, color = Web.muted) }
        if (current == null) {
            if (error == null) Text("Loading…")
            OutlineButton({ nav.push(Screen.Home) }) { Text("All workspaces") }
            return@WorkspaceSettingsLayout
        }
        val team = current.optJSONArray("agents").strings()
        val lead = current.str("lead").orEmpty()
        val byId = people.associateBy { it.id }
        val currentWorkspace = Parse.workspace(current)
        Surface(shape = Web.panel, border = BorderStroke(1.dp, Web.border)) {
            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                WorkspaceLogoPicker(api, currentWorkspace.copy(logo = logoDraft ?: currentWorkspace.logo),
                    busy || readingLogo, { readingLogo = it }) { logoDraft = it }
                OutlineButton({
                    val logo = logoDraft ?: return@OutlineButton
                    busy = true
                    error = null
                    status = null
                    scope.launch {
                        apiAttempt(nav, { error = it }) {
                            val response = if (logo == WorkspaceLogo.Initials) api.delete("$base/logo")
                                else api.put("$base/logo", logo.input())
                            JSONObject(response)
                        }?.let {
                            data = it
                            logoDraft = null
                            status = "Logo saved."
                            onLogoChange(Parse.workspace(it).logo)
                            onChange()
                        }
                        busy = false
                    }
                }, enabled = logoDraft != null && !busy && !readingLogo) { Text("Save logo") }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            WorkspaceSectionHeading("Team and org chart", "Who reports to whom. Agents hand work along this chart.",
                if (editTeam) "Done" else "Add agent") { editTeam = !editTeam }
            if (editTeam) {
                Column(Modifier.fillMaxWidth().border(Web.stroke, Web.border, Web.panel).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val freeById = people.associate { it.id to isFreeTierAgent(it, endpointsById) }
                    Choice("Workspace lead", lead, listOf("" to "No lead") + people.map {
                        it.id to (it.name + if (freeById[it.id] == true) " (free tier — worker only)" else "")
                    }, optionEnabled = { id -> id.isEmpty() || freeById[id] != true }) {
                        val patch = if (it.isEmpty()) json("lead" to null)
                        else json("lead" to it, "agents" to JSONArray((listOf(it) + team).distinct()))
                        save(patch, "Lead saved.")
                    }
                    AgentPicker(people, team, lead) { save(json("agents" to JSONArray(it)), "Team saved.") }
                }
            }
            val nodes = current.optJSONObject("org")?.optJSONObject("nodes")
            val reports = team.distinct().groupBy { id -> nodes?.optJSONObject(id)?.str("reportsTo")?.takeIf { it in team && it != id } }
            BoxWithConstraints(Modifier.fillMaxWidth().border(Web.stroke, Web.border, Web.panel)) {
                Row(Modifier.horizontalScroll(rememberScrollState()).widthIn(min = maxWidth).padding(16.dp),
                    horizontalArrangement = Arrangement.Center) {
                    OrgBranch(api, null, reports, byId, lead, emptySet())
                }
            }
        }
        val folders = current.optJSONArray("folders").objects { it }
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            WorkspaceSectionHeading("Folders", "Agents of this workspace can see these. Read-only or editable per folder.",
                "Add folder") { addFolder = !addFolder }
            if (addFolder) {
                WebField(path, { path = it }, label = "Folder path", placeholder = { Text("/home/you/data") },
                    singleLine = true, modifier = Modifier.fillMaxWidth())
                Choice("Access", access, folderAccess) { access = it }
                PrimaryButton({
                    save(json("folders" to JSONArray(folders + json("path" to path.trim(), "access" to access))), "Folder added.") {
                        path = ""; access = "read"; addFolder = false
                    }
                }, enabled = !busy && path.isNotBlank()) { Text("Add") }
            }
            WorkspaceFolderRow(mainFolder) {
                Text("main · sessions start here", Modifier.background(Color(0xFFFFF1D6), Web.control)
                    .padding(horizontal = 5.dp), color = Color(0xFF8A5A00), style = webText(10, FontWeight.Bold, 16))
                Text("Editable", Modifier.background(Color(0xFFF1F5F9), CircleShape)
                    .padding(horizontal = 10.dp, vertical = 3.dp), style = webText(12, FontWeight.Bold, 17))
            }
            folders.forEachIndexed { index, folder ->
                WorkspaceFolderRow(folder.optString("path")) {
                    Choice("Access", folder.optString("access"), folderAccess, enabled = !busy) { next ->
                        val updated = folders.mapIndexed { i, f ->
                            if (i == index) json("path" to f.optString("path"), "access" to next) else f
                        }
                        save(json("folders" to JSONArray(updated)), "Access saved.")
                    }
                    OutlineButton({ save(json("folders" to JSONArray(folders.filterIndexed { i, _ -> i != index })), "Folder removed.") },
                        enabled = !busy) { Text("Remove") }
                }
            }
            Text("Read-only is enforced where the coding agent supports a deny rule (Claude Code). Elsewhere it is a request in the agent's instructions, not a sandbox.",
                Modifier.fillMaxWidth().padding(top = 14.dp).background(Color(0xFFFFF6E0), Web.control)
                    .padding(horizontal = 12.dp, vertical = 8.dp), style = webText(14, line = 19))
        }
        WorkspaceCard("Cost") {
            CheckLabel("Free mode: only the lead uses paid plans", current.optBoolean("freeMode"), !busy) {
                save(json("freeMode" to it), "Free mode saved.")
            }
            Text("Every other agent runs only on options that cost nothing: free cloud tiers (OpenRouter, Groq, Google Gemini, NVIDIA Build, OpenCode Zen), a model on this computer, or a coding agent you mark below. Free-tier agents are workers only. Sessions already running keep their coding agent until they end.", color = Web.muted)
            CheckLabel("No free cloud tiers here", current.optBoolean("noFreeCloudTiers"), !busy) {
                save(json("noFreeCloudTiers" to it), "Saved.")
            }
            Text("Free cloud providers (OpenRouter, Groq, Google Gemini, NVIDIA Build, OpenCode Zen) never run in this workspace, even in free mode.", color = Web.muted)
            val clis = team.filter { it != lead }.flatMap { byId[it]?.sources.orEmpty().map { source -> source.first } }
                .filter { it.isNotBlank() }.distinct()
            if (clis.isNotEmpty()) {
                Text("Coding agents that cost you nothing", style = MaterialTheme.typography.titleMedium)
                Text("Tick a coding agent you use on a free plan (for example Antigravity with a personal Google account). Free mode then lets the team use it.", color = Web.muted)
                SourceChecks(current, "freeSources", clis, !busy) { save(it, "Saved.") }
            }
        }
        WorkspaceCard("Sensitive data") {
            val sensitive = current.optBoolean("sensitive")
            CheckLabel("This workspace holds sensitive data", sensitive, !busy) { save(json("sensitive" to it), "Saved.") }
            Text("Only a model on this computer may run here, or a paid source you allow below. Free cloud tiers never run in a sensitive workspace, even when allowed below. Agents keep what they learn here in this workspace's project memory.", color = Web.muted)
            if (sensitive) {
                val freeEndpointIds = endpointsById.values.filter { isFreeCloudEndpoint(it) }.map { it.id() }.toSet()
                val sources = team.flatMap { byId[it]?.sources.orEmpty().map { source -> source.second } } +
                    current.optJSONArray("allowedSources").strings()
                Text("Also allowed here", style = MaterialTheme.typography.titleMedium)
                Text("Tick a source only if its provider may see this data. Models on this computer need no tick.", color = Web.muted)
                SourceChecks(current, "allowedSources", sources.filter { it.isNotBlank() && it !in freeEndpointIds }.distinct(), !busy) { save(it, "Saved.") }
            }
        }
        WorkspaceCard("Delete workspace") {
            Text("Removes the workspace only. Its folders, files and agents stay.", color = Web.muted)
            OutlineButton({ confirm = true }, enabled = !busy) { Text("Delete workspace…", color = MaterialTheme.colorScheme.error) }
        }
        if (confirm) ConfirmAction("Delete workspace", "Removes the workspace only. Its folders, files and agents stay.",
            "Delete ${current.optString("name")}", { confirm = false }) {
            confirm = false
            busy = true
            scope.launch {
                if (apiAttempt(nav, { error = it }) { api.delete(base) } != null) onDeleted()
                busy = false
            }
        }
    }
}

@Composable
private fun WorkspaceSettingsLayout(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 1100.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)) { content() }
    }
}

@Composable
private fun WorkspaceSectionHeading(title: String, description: String, action: String, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(buildAnnotatedString {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold, fontSize = 15.sp)) { append(title) }
            append("  ")
            append(description)
        }, Modifier.weight(1f).semantics { heading() }, style = webText(16))
        OutlineButton(onClick) { Text(action, style = webText(14, FontWeight.Bold)) }
    }
}

@Composable
private fun WorkspaceFolderRow(path: String, actions: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().border(Web.stroke, Web.border, Web.panel).padding(horizontal = 16.dp, vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(path, Modifier.weight(1f).background(Color(0xFFF1F5F9), Web.row).border(Web.stroke, Web.border, Web.row)
            .padding(horizontal = 6.dp, vertical = 2.dp), style = webText(13).copy(fontFamily = Web.mono))
        actions()
    }
}

@Composable
private fun OrgBranch(api: Api, id: String?, reports: Map<String?, List<String>>, agents: Map<String, Agent>, lead: String,
                      seen: Set<String>, modifier: Modifier = Modifier) {
    val agent = agents[id]
    val children = reports[id].orEmpty().filterNot { it in seen }
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 400.dp).background(if (id == null) Web.surface2 else Web.surface, Web.panel)
            .border(Web.stroke, if (id == null) Web.borderStrong else Web.border, Web.panel)
            .padding(horizontal = 12.dp, vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            if (agent != null) {
                ChatAvatar(api, agent.id, agent.name, "agent", agent.avatar, 40.dp)
                Spacer(Modifier.height(8.dp))
            }
            Text(buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(agent?.name ?: id ?: "You") }
                if (id == lead) append(" · lead")
            }, style = webText(14, line = 20), textAlign = TextAlign.Center)
            agent?.role?.takeIf { it.isNotBlank() }?.let {
                Text(it, style = webText(14, line = 20), textAlign = TextAlign.Center)
            }
        }
        if (children.isNotEmpty()) {
            Box(Modifier.width(2.dp).height(22.dp).background(Web.borderStrong))
            Row {
                children.forEachIndexed { index, child ->
                    val connector = if (children.size == 1) Modifier else Modifier.drawBehind {
                        val center = size.width / 2
                        val stroke = 2.dp.toPx()
                        val left = if (index == 0) center else 0f
                        val right = if (index == children.lastIndex) center else size.width
                        drawLine(Web.borderStrong, Offset(left, stroke / 2), Offset(right, stroke / 2), stroke)
                        drawLine(Web.borderStrong, Offset(center, 0f), Offset(center, 22.dp.toPx()), stroke)
                    }.padding(start = 8.dp, end = 8.dp, top = 22.dp)
                    OrgBranch(api, child, reports, agents, lead, seen + child, connector)
                }
            }
        }
    }
}

@Composable
private fun SourceChecks(data: JSONObject, key: String, sources: List<String>, enabled: Boolean, save: (JSONObject) -> Unit) {
    val selected = data.optJSONArray(key).strings()
    sources.forEach { source ->
        CheckLabel(source, source in selected, enabled) {
            save(json(key to JSONArray(if (it) selected + source else selected - source)))
        }
    }
}

@Composable
internal fun ConfirmAction(title: String, description: String, action: String, close: () -> Unit, confirm: () -> Unit) {
    AlertDialog(onDismissRequest = close, title = { Text(title) }, text = { Text(description) },
        confirmButton = { PrimaryButton(confirm) { Text(action) } }, dismissButton = { QuietButton(close) { Text("Cancel") } })
}
