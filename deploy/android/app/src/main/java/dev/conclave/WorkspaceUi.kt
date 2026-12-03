package dev.conclave

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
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
                    optionEnabled: (String) -> Boolean = { true }, pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton({ open = true }, enabled = enabled, shape = Web.control) {
            Text("$label · ${options.firstOrNull { it.first == value }?.second ?: value} ▾")
        }
        DropdownMenu(open, { open = false }) {
            options.forEach { (id, title) ->
                DropdownMenuItem({ Text(title) }, { open = false; pick(id) }, enabled = enabled && optionEnabled(id))
            }
        }
    }
}

@Composable
internal fun CheckLabel(label: String, checked: Boolean, enabled: Boolean = true, change: (Boolean) -> Unit) {
    Row(Modifier.heightIn(min = 48.dp).toggleable(checked, enabled = enabled, role = Role.Checkbox, onValueChange = change),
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
                TextButton({ parent?.let { path = it } }, enabled = parent != null) { Text("↑ Up") }
                Text(folder?.optString("path") ?: "Loading…", fontFamily = FontFamily.Monospace)
            }
            error?.let { ErrorBanner(it) }
            val dirs = folder?.optJSONArray("entries").objects { it }.filter { it.optString("type") == "directory" }
            if (folder != null && dirs.isEmpty()) Text("No folders inside.", color = Web.muted)
            LazyColumn(Modifier.heightIn(max = 280.dp)) {
                items(dirs, key = { it.optString("path") }) { dir ->
                    TextButton({ path = dir.getString("path") }) { Text("📁 ${dir.optString("name")}") }
                }
            }
        }
    }, confirmButton = {
        Button({ folder?.let { pick(it.getString("path")) } }, enabled = folder != null) { Text("Use this folder") }
    }, dismissButton = { TextButton(close) { Text("Cancel") } })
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
    var cases by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var team by remember { mutableStateOf<List<String>>(emptyList()) }
    var lead by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var path by remember { mutableStateOf("") }
    var existing by remember { mutableStateOf(false) }
    val preparedFolders = remember { mutableMapOf<Pair<String, String?>, String>() }
    var browsing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(api) {
        apiAttempt(nav, { error = it }) {
            val people = Parse.agents(api.get("api/agents"))
            cases = JSONArray(api.get("api/cases")).objects { it }
            val nodes = JSONObject(api.get("api/org")).optJSONObject("nodes")
            lead = (people.firstOrNull {
                val n = nodes?.optJSONObject(it.id)
                n != null && n.optString("reportsTo") == "human" && (n.optJSONArray("canDelegateTo")?.length() ?: 0) > 0
            } ?: people.firstOrNull())?.id.orEmpty()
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
        cancel?.let { TextButton(it) { Text("Cancel") } }
        return
    }
    OutlinedTextField(name, { name = it.take(60) }, label = { Text("Name") }, placeholder = { Text("e.g. Shop app") },
        singleLine = true, modifier = Modifier.fillMaxWidth())
    Text("Main folder", style = MaterialTheme.typography.titleMedium)
    Row(verticalAlignment = Alignment.CenterVertically) {
        RadioButton(!existing, { existing = false }); Text("A new folder", Modifier.clickable { existing = false })
        RadioButton(existing, { existing = true }); Text("A folder you already have", Modifier.clickable { existing = true })
    }
    if (!existing) Text("Created as ${caseSlug(name.trim())} in your cases folder.", color = Web.muted)
    else {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(path, { path = it }, label = { Text("Folder") },
                placeholder = { Text("/home/you/projects/shop-app") }, singleLine = true, modifier = Modifier.weight(1f))
            TextButton({ browsing = true }) { Text("Browse…") }
        }
        known?.let { Text("Already a case: ${it.optString("name")}.", color = Web.muted) }
        if (cases.isNotEmpty()) Choice("Your cases", known?.optString("path").orEmpty(),
            cases.map { it.optString("path") to it.optString("name") }) { path = it }
    }
    Choice("Workspace lead", lead, listOf("" to "No lead yet") + people.map { it.id to it.name }) {
        lead = it
        if (it.isNotEmpty()) team = (listOf(it) + team).distinct()
    }
    Text("The lead reports to you, runs meetings and hands work to the others.", color = Web.muted)
    AgentPicker(people, team, lead) { team = it }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        cancel?.let { TextButton(it, enabled = !busy) { Text("Cancel") } }
        Button({
            val wsName = name.trim()
            val selectedTeam = team
            val selectedLead = lead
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
                    Parse.workspace(JSONObject(api.post("api/workspaces", body)))
                }
                busy = false
                if (created != null) onCreated(created)
            }
        }, enabled = !busy && name.isNotBlank() && (!existing || folder.isNotEmpty())) {
            Text(if (busy) "Creating…" else "Create workspace")
        }
    }
    if (browsing) FolderPicker(api, nav, folder, { browsing = false }) { path = it; browsing = false }
}

private val folderAccess = listOf("read" to "Read only", "edit" to "Editable")

@Composable
internal fun WorkspaceSettingsPage(api: Api, nav: Nav, ws: Workspace, onChange: () -> Unit, onDeleted: () -> Unit) {
    val scope = rememberCoroutineScope()
    val base = "api/workspaces/${enc(ws.id)}"
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var people by remember { mutableStateOf<List<Agent>>(emptyList()) }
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

    Page("Workspace settings") {
        TextButton({ nav.push(Screen.Home) }) { Text("All workspaces") }
        error?.let { ErrorBanner(it) }
        status?.let { Text(it, color = Web.muted) }
        val current = data
        if (current == null) {
            if (error == null) Text("Loading…")
            return@Page
        }
        val team = current.optJSONArray("agents").strings()
        val lead = current.str("lead").orEmpty()
        val byId = people.associateBy { it.id }
        val host = current.optString("host", "local").let { if (it == "local") "this computer" else it }
        Text("${current.optString("name")} · site: $host (every agent and folder of this workspace lives there)", color = Web.muted)
        WorkspaceCard("Team and org chart") {
            Text("Who reports to whom. Agents hand work along this chart.", color = Web.muted)
            TextButton({ editTeam = !editTeam }) { Text(if (editTeam) "Done" else "Add agent") }
            if (editTeam) {
                Choice("Workspace lead", lead, listOf("" to "No lead") + people.map { it.id to it.name }) {
                    val patch = if (it.isEmpty()) json("lead" to null)
                    else json("lead" to it, "agents" to JSONArray((listOf(it) + team).distinct()))
                    save(patch, "Lead saved.")
                }
                AgentPicker(people, team, lead) { save(json("agents" to JSONArray(it)), "Team saved.") }
            }
            Text("You", style = MaterialTheme.typography.titleMedium)
            val nodes = current.optJSONObject("org")?.optJSONObject("nodes")
            val reports = team.groupBy { id -> nodes?.optJSONObject(id)?.str("reportsTo")?.takeIf { it in team && it != id } }
            OrgBranch(null, reports, byId, lead, emptySet(), 1)
        }
        val folders = current.optJSONArray("folders").objects { it }
        WorkspaceCard("Folders") {
            Text("Agents of this workspace can see these. Read-only or editable per folder.", color = Web.muted)
            Text(mainFolder, fontFamily = FontFamily.Monospace)
            Text("main · sessions start here · Editable", color = Web.muted)
            TextButton({ addFolder = !addFolder }) { Text("Add folder") }
            if (addFolder) {
                OutlinedTextField(path, { path = it }, label = { Text("Folder path") }, placeholder = { Text("/home/you/data") },
                    singleLine = true, modifier = Modifier.fillMaxWidth())
                Choice("Access", access, folderAccess) { access = it }
                Button({
                    save(json("folders" to JSONArray(folders + json("path" to path.trim(), "access" to access))), "Folder added.") {
                        path = ""; access = "read"; addFolder = false
                    }
                }, enabled = !busy && path.isNotBlank()) { Text("Add") }
            }
        }
        WorkspaceCard("More folders") {
            folders.forEachIndexed { index, folder ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(folder.optString("path"), Modifier.weight(1f), fontFamily = FontFamily.Monospace)
                    Choice("Access", folder.optString("access"), folderAccess) { next ->
                        val updated = folders.mapIndexed { i, f ->
                            if (i == index) json("path" to f.optString("path"), "access" to next) else f
                        }
                        save(json("folders" to JSONArray(updated)), "Access saved.")
                    }
                    TextButton({ save(json("folders" to JSONArray(folders.filterIndexed { i, _ -> i != index })), "Folder removed.") },
                        enabled = !busy) { Text("Remove") }
                }
            }
            Text("Read-only is enforced where the coding agent supports a deny rule (Claude Code). Elsewhere it is a request in the agent's instructions, not a sandbox.", color = Web.muted)
        }
        WorkspaceCard("Cost") {
            CheckLabel("Free mode: only the lead uses paid plans", current.optBoolean("freeMode"), !busy) {
                save(json("freeMode" to it), "Free mode saved.")
            }
            Text("Every other agent runs only on options that cost nothing: free OpenRouter or OpenCode models, a model on this computer, or a coding agent you mark below. An agent with none of these in its CLI list is not started, and the chat says why. Sessions already running keep their coding agent until they end.", color = Web.muted)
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
            Text("Only a model on this computer may run here, or a source you allow below. Agents keep what they learn here in this workspace's project memory. Sessions already running keep their model: close them after you tick this. It is not a sandbox: agents of other workspaces run under the same account and could still open the folder.", color = Web.muted)
            if (sensitive) {
                val sources = team.flatMap { byId[it]?.sources.orEmpty().map { source -> source.second } } +
                    current.optJSONArray("allowedSources").strings()
                Text("Also allowed here", style = MaterialTheme.typography.titleMedium)
                Text("Tick a source only if its provider may see this data. Models on this computer need no tick.", color = Web.muted)
                SourceChecks(current, "allowedSources", sources.filter { it.isNotBlank() }.distinct(), !busy) { save(it, "Saved.") }
            }
        }
        WorkspaceCard("Delete workspace") {
            Text("Removes the workspace only. Its folders, files and agents stay.", color = Web.muted)
            OutlinedButton({ confirm = true }, enabled = !busy) { Text("Delete workspace…", color = MaterialTheme.colorScheme.error) }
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
private fun OrgBranch(parent: String?, reports: Map<String?, List<String>>, agents: Map<String, Agent>, lead: String,
                      seen: Set<String>, depth: Int) {
    reports[parent].orEmpty().filterNot { it in seen }.forEach { id ->
        val agent = agents[id]
        Column(Modifier.padding(start = (depth.coerceAtMost(8) * 20).dp)) {
            Text("↳ ${agent?.name ?: id}${if (id == lead) " · lead" else ""}", style = MaterialTheme.typography.titleMedium)
            agent?.role?.takeIf { it.isNotBlank() }?.let { Text(it, color = Web.muted) }
        }
        OrgBranch(id, reports, agents, lead, seen + id, depth + 1)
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
        confirmButton = { Button(confirm) { Text(action) } }, dismissButton = { TextButton(close) { Text("Cancel") } })
}
