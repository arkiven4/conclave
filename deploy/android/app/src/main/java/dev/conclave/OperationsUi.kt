package dev.conclave

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

@Composable
internal fun UsagePage(api: Api, nav: Nav, live: Live) {
    val usage = workData(nav, api) { api.get("api/agents/usage").rows() }
    val tasks = taskData(api, nav, live)
    val tokens = workData(nav, api) {
        Parse.agents(api.get("api/agents")).map { a ->
            a.name to JSONObject(api.get("api/agents/${enc(a.id)}/insights")).optLong("weekTokens")
        }
    }
    WorkPage {
        WithWorkActions(nav) { state, run ->
            WorkPageHeading("Usage", "Plan limits per coding agent, tokens per agent. When one drops below its floor, new work moves to the next in the agent's chain.") {
                WorkButton(if (state.busy) "Reading…" else "Read again", enabled = !state.busy) {
                    run {
                        api.post("api/agents/usage/refresh")
                        usage.value = api.get("api/agents/usage").rows()
                        usage.error = null
                        tokens.reload()
                        state.status = "Plan limits refreshed."
                    }
                }
            }
        }
        Section("Plan limits")
        WorkResult(usage) { readings ->
            if (readings.isEmpty()) Meta("No plan readings yet.")
            Actions {
                readings.forEach { u ->
                    WorkBox(Modifier.widthIn(max = 270.dp).width(270.dp)) {
                        val pct = u.str("remainingPct")?.toDoubleOrNull()?.roundToInt()
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Box(Modifier.weight(1f)) { Strong(u.optString("label")) }
                            val label = if (u.optString("tier") == "local") {
                                if ((pct ?: 0) > 0) "Running" else "Not reachable"
                            } else pct?.let { "$it%" } ?: "—"
                            Strong(label)
                        }
                        if (u.optString("tier") == "local") {
                            Meta("On this computer, no plan limit." + if ((pct ?: 0) > 0) "" else " Start the model server to use it.")
                        } else {
                            Meter((pct ?: 0) / 100f, pct != null && pct < 20)
                            Meta(listOfNotNull(pct?.let { "$it% left" } ?: "No reading",
                                u.optLong("resetsAt").takeIf { it > 0 }?.let { "resets " + dateTime(it) }, u.str("note")).joinToString(" · "))
                        }
                    }
                }
            }
        }
        val weekly: @Composable () -> Unit = {
            Section("Tokens this week, by agent")
            WorkResult(tokens) { list ->
                val max = list.maxOfOrNull { it.second }?.coerceAtLeast(1) ?: 1
                WorkBox {
                    list.forEach { (name, n) ->
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(name, Modifier.weight(1f))
                            Box(Modifier.weight(2f)) { Meter(n.toFloat() / max) }
                            Meta("%,d".format(n))
                        }
                    }
                    Meta("Claude sessions only: other coding agents keep no dated usage.")
                }
            }
        }
        val reroutes: @Composable () -> Unit = {
            Section("Recent reroutes")
            WorkResult(tasks) { list ->
                val found = list.filter { it.optString("reason").contains("reroute", ignoreCase = true) }.take(15)
                if (found.isEmpty()) Meta("No work was moved to another coding agent.")
                found.forEach { t ->
                    Text(t.optString("title"))
                    Meta("${t.optString("reason")} · ${ago(t.optLong("updatedAt"))}")
                }
            }
        }
        BoxWithConstraints {
            if (maxWidth >= 650.dp) Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) { weekly() }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) { reroutes() }
            } else Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { weekly(); reroutes() }
        }
        QuotaFloors(api, nav, usage.value.orEmpty())
    }
}

@Composable
private fun Meter(fraction: Float, low: Boolean = false) {
    LinearProgressIndicator(progress = { fraction.coerceIn(0f, 1f) },
        modifier = Modifier.fillMaxWidth(), color = if (low) Web.error else Web.accent, trackColor = Web.surface2)
}

@Composable
private fun QuotaFloors(api: Api, nav: Nav, usage: List<JSONObject>) {
    val quota = workData(nav, api) { JSONObject(api.get("api/agents/quota")) }
    WorkResult(quota) { q ->
        val base = "api/agents/quota"
        val floor = q.optString("minRemainingPct")
        val sources = q.optJSONObject("sources") ?: JSONObject()
        WorkBox {
            Section("Quota floor")
            Meta("Below this much left, work moves to the next coding agent in the chain.")
            WithWorkActions(nav) { state, run ->
                fun put(body: JSONObject) = run {
                    quota.value = JSONObject(api.put(base, body))
                    state.status = "Saved. New work uses the updated quota rules."
                }
                if (state.busy) Meta("Saving…")
                FloorField("Every source", floor, "", false, !state.busy) { put(json("minRemainingPct" to it)) }
                usage.forEach { u ->
                    val source = u.optString("source")
                    key(source) {
                        FloorField(u.optString("label"), sources.optJSONObject(source)?.optString("minRemainingPct").orEmpty(),
                            floor, true, !state.busy) { pct ->
                            val next = JSONObject(sources.toString())
                            if (pct == null) next.remove(source) else next.put(source, json("minRemainingPct" to pct))
                            put(json("sources" to next))
                        }
                    }
                }
                val bench = q.optJSONObject("bench") ?: JSONObject()
                val keys = bench.keys().asSequence().filter { bench.optJSONObject(it)?.optLong("until")?.let { until -> until > System.currentTimeMillis() } == true }.toList()
                if (keys.isNotEmpty()) Section("Benched now")
                keys.forEach { k ->
                    val reason = bench.getJSONObject(k)
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Strong(k)
                            Meta("until ${dateTime(reason.optLong("until"))} · ${reason.optString("reason")}")
                        }
                        WorkButton("Let it run", enabled = !state.busy) { put(json("unbench" to JSONArray(listOf(k)))) }
                    }
                }
            }
        }
    }
}

@Composable
private fun FloorField(label: String, current: String, hint: String, optional: Boolean, enabled: Boolean, save: (Double?) -> Unit) {
    var text by remember(current) { mutableStateOf(current) }
    val pct = text.toDoubleOrNull()
    val valid = if (pct == null) optional && text.isBlank() else pct in 0.0..100.0
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        WebField(text, { text = it.take(12) }, modifier = Modifier.weight(1f), label = label,
            placeholder = { Text(hint) }, suffix = { Text("%") }, singleLine = true,
            keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal))
        WorkButton("Save", enabled = enabled && valid && text != current) { save(pct) }
    }
}

@Composable
internal fun ComputersPage(api: Api, nav: Nav, workspaces: List<Workspace>, admin: Boolean) {
    val member = workData(nav, api) { JSONObject(api.get("api/member")) }
    val members = workData(nav, api) { api.get("api/hub/members").rows() }
    val clis = installedClis(api, nav)
    val sessions = workData(nav, api) { api.sessions() }
    var adding by remember { mutableStateOf(false) }
    WorkPage {
        WorkPageHeading("Computers", "This computer is the hub. Other computers join as members and host their own workspaces.") {
            if (admin) WorkButton("Add a computer", true) { adding = !adding }
        }
        Meta("A member keeps working when the hub is offline; its sessions rejoin the hub when it comes back. Members connect only over Tailscale or your local network.")
        member.value?.takeIf { it.optBoolean("configured") }?.let {
            Meta("This computer works for a hub: ${it.optJSONObject("status")?.optString("state") ?: "unknown"}.")
        }
        if (adding && admin) AddComputer(api, nav, members::reload)
        val live = sessions.value.orEmpty().count { !it.stopped }
        val hub: @Composable () -> Unit = {
            WorkBox {
                Section("This computer")
                Meta("hub · Online · $live session" + if (live == 1) "" else "s")
                Facts("Workspaces" to computerWorkspaces(workspaces, "local"), "Coding agents" to clis.value.orEmpty().joinToString(", ") { it.first })
                WorkButton("Sessions") { nav.push(Screen.Global(Destination.Sessions)) }
            }
        }
        members.error?.let { ErrorBanner(it) }
        if (members.value == null && members.error == null) Meta("Loading…")
        val computers = members.value.orEmpty()
        BoxWithConstraints {
            if (maxWidth >= 720.dp) Column {
                (listOf<JSONObject?>(null) + computers).chunked(2).forEach { row ->
                    Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        row.forEach { m ->
                            Box(Modifier.weight(1f)) {
                                if (m == null) hub()
                                else key(m.id()) { MemberComputer(api, nav, m, workspaces, admin, members::reload) }
                            }
                        }
                        if (row.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            } else Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                hub()
                computers.forEach { m -> key(m.id()) { MemberComputer(api, nav, m, workspaces, admin, members::reload) } }
            }
        }
    }
}

private fun computerWorkspaces(workspaces: List<Workspace>, host: String) =
    workspaces.filter { it.host == host }.joinToString(", ") { it.name }.ifEmpty { "none" }

@Composable
internal fun AddComputer(api: Api, nav: Nav, refresh: () -> Unit, title: String = "Add a computer",
                         submit: String = "Create its join token", linkToComputers: Boolean = false) {
    var name by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<JSONObject?>(null) }
    WorkBox {
        Section(title)
        WorkField("Computer name", name, hint = "e.g. office-pc") { name = it }
        WithWorkActions(nav) { state, run ->
            WorkButton(if (state.busy) "Creating token…" else submit, true, name.isNotBlank() && !state.busy) {
                run {
                    result = JSONObject(api.post("api/hub/members", json("name" to name.trim())))
                    name = ""
                    refresh()
                }
            }
        }
        result?.let {
            Text("Token for ${it.optString("name")}. It is shown only once: copy it now.")
            SelectionContainer { Text(it.optString("token")) }
            Meta("On that computer, open Conclave's setup, choose \"Extra computer (joins a hub)\" and paste this hub's address and the token.")
            if (linkToComputers) WorkButton("Check the connection in Computers") {
                nav.push(Screen.Global(Destination.Computers))
            }
        }
    }
}

@Composable
private fun MemberComputer(api: Api, nav: Nav, m: JSONObject, workspaces: List<Workspace>, admin: Boolean, refresh: () -> Unit) {
    val base = "api/hub/members/${enc(m.id())}"
    val name = m.optString("name")
    var open by remember { mutableStateOf(false) }
    var remove by remember { mutableStateOf(false) }
    val online = m.optBoolean("online")
    val lastSeen = m.optLong("lastSeen")
    val status = if (online) "Online" else if (lastSeen > 0) "Offline · last seen ${ago(lastSeen)}" else "Never seen"
    WorkBox {
        Section(name)
        Meta("member · $status", if (online) Web.ok else Web.muted)
        Facts("Workspaces" to computerWorkspaces(workspaces, m.id()), "Coding agents" to m.optJSONArray("clis").strings().joinToString(", "))
        WithWorkActions(nav) { state, run ->
            Actions {
                WorkButton(if (open) "Hide details" else "Details and log") { open = !open }
                if (admin && !online && m.str("wakeMac") != null) WorkButton("Wake", true, !state.busy) {
                    run {
                        val sent = JSONObject(api.post("$base/wake")).optBoolean("sent")
                        state.status = if (sent) "Wake packet sent. It shows online once it says hello." else "The packet could not be sent from this computer."
                    }
                }
                if (admin) WorkButton("Remove", enabled = !state.busy) { remove = true }
            }
            if (remove) ConfirmWork("Remove $name? It can no longer join this hub with its token.", "Remove", { remove = false }) {
                run { api.delete(base); refresh() }
            }
        }
        if (open) MemberDetails(api, nav, base, m, admin, refresh)
    }
}

@Composable
private fun MemberDetails(api: Api, nav: Nav, base: String, m: JSONObject, admin: Boolean, refresh: () -> Unit) {
    val jobs = workData(nav, api, base) { api.get("$base/jobs").rows() }
    var mac by remember(m.str("wakeMac")) { mutableStateOf(m.optString("wakeMac")) }
    Facts("Folders" to m.optJSONArray("cases").strings().joinToString(", "), "Version" to m.optString("version"),
        "Emergency stop" to if (m.optBoolean("estop")) "on" else "off")
    if (admin) {
        WorkField("Wake address (MAC)", mac, hint = "aa:bb:cc:dd:ee:ff") { mac = it }
        WithWorkActions(nav) { state, run ->
            WorkButton("Save", enabled = !state.busy) {
                run { api.patch(base, json("wakeMac" to mac)); state.status = "Saved."; refresh() }
            }
        }
        Meta("Wake works when this computer and that one share a local network.")
    }
    Section("Log")
    WorkButton("Refresh", click = jobs::reload)
    WorkResult(jobs) { list ->
        if (list.isEmpty()) Meta("No jobs since this hub started.")
        list.forEach { j ->
            val folder = j.str("caseName")?.let { " in $it" }.orEmpty()
            Text(if (j.optString("kind") == "start") "Start ${j.optString("agentName")} (${j.optString("cli")})$folder" else "Stop a session")
            Meta(listOfNotNull(j.str("state"), j.str("reason"), ago(j.optLong("updatedAt"))).joinToString(" · "))
        }
    }
}
