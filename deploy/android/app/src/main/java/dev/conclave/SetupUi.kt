package dev.conclave

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import org.json.JSONObject

internal fun setupSteps(member: Boolean) = if (member) listOf("This computer", "Coding agents", "Your profile")
    else listOf("This computer", "Coding agents", "Models", "Computers", "First agents", "Your profile")

@Composable
internal fun SetupWizard(api: Api, nav: Nav, account: Account, onDone: (JSONObject) -> Unit) {
    val member = workData(nav, api) { JSONObject(api.get("api/member")) }
    var joining by remember { mutableStateOf(api.deviceText("setup:role") == "member") }
    var index by remember { mutableIntStateOf(api.deviceText("setup:step")?.toIntOrNull()?.coerceIn(0, 5) ?: 0) }
    val savedMember = member.value?.takeIf { it.optBoolean("configured") }
    val steps = setupSteps(joining || savedMember != null)
    val blocked = member.value == null || (joining && savedMember == null)
    val current = if (blocked) 0 else index.coerceIn(steps.indices)
    val team = remember { SetupTeamDraft() }
    var joinedNow by remember { mutableStateOf(false) }
    fun go(next: Int) {
        index = next
        api.saveDeviceText("setup:step", next.toString())
    }

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        key(current) {
            WorkColumn(Modifier.widthIn(max = 920.dp).fillMaxSize().imePadding()) {
                WithWorkActions(nav) { action, run ->
                    BackHandler(current > 0 || action.busy) { if (!action.busy) go(current - 1) }
                    BoxWithConstraints(Modifier.fillMaxWidth()) {
                        val compact = maxWidth < 740.dp
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            steps.forEachIndexed { i, title ->
                                Row(
                                    Modifier.heightIn(min = 48.dp)
                                        .semantics { contentDescription = title }
                                        .selectable(i == current, enabled = !action.busy && (!blocked || i == 0), role = Role.Tab) { go(i) }
                                        .padding(horizontal = 4.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Surface(shape = CircleShape, color = when {
                                        i == current -> Web.accent
                                        i < current -> Web.successFill
                                        else -> Web.surface
                                    }, border = BorderStroke(1.dp, when {
                                        i == current -> Web.accent
                                        i < current -> Web.successStroke
                                        else -> Web.borderStrong
                                    })) {
                                        Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                                            Text(if (i < current) "✓" else "${i + 1}",
                                                color = if (i == current) Web.accentInk else Web.text)
                                        }
                                    }
                                    if (!compact || i == current) Text(title, style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = if (i == current) FontWeight.SemiBold else FontWeight.Normal)
                                }
                                if (i < steps.lastIndex) HorizontalDivider(Modifier.weight(1f).padding(horizontal = 4.dp),
                                    color = if (i < current) Web.successStroke else Web.borderStrong)
                            }
                        }
                    }
                    key(current, steps[current]) {
                        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            Head(steps[current])
                            when (steps[current]) {
                                "This computer" -> WorkResult(member) {
                                    if (joinedNow) Meta("This computer is now a member. It connects to the hub in a moment.", Web.ok)
                                    ComputerRole(api, nav, joining, savedMember, {
                                        joining = it
                                        go(0)
                                        api.saveDeviceText("setup:role", if (it) "member" else "hub")
                                    }, { joined ->
                                        joinedNow = true
                                        member.value = joined
                                        member.reload()
                                    })
                                }
                                "Coding agents" -> CodingAgentsForm(api, nav, account.admin)
                                "Models" -> ModelsForm(api, nav)
                                "Computers" -> MemberComputerForm(api, nav)
                                "First agents" -> FirstAgentsForm(api, nav, team, action.busy)
                                "Your profile" -> ProfileForm(api, nav, account, "Save and finish setup") { profile ->
                                    api.post("api/conclave/setup-done")
                                    api.saveDeviceText("setup:step", null)
                                    api.saveDeviceText("setup:role", null)
                                    onDone(profile)
                                }
                            }
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (current > 0) WorkButton("Back", enabled = !action.busy) { go(current - 1) }
                                Spacer(Modifier.weight(1f))
                                if (current < steps.lastIndex) {
                                    val isTeam = steps[current] == "First agents"
                                    val create = isTeam && team.canCreate
                                    if (isTeam && (create || !team.loaded)) TextButton({ go(current + 1) }, enabled = !action.busy) { Text("Skip") }
                                    WorkButton(
                                        if (action.busy) "Working…" else if (create && team.rows.isNotEmpty()) "Create team" else "Next",
                                        primary = true, enabled = !blocked && !action.busy && (!isTeam || (team.loaded && team.naming == null)),
                                    ) {
                                        if (create) run { team.create(api); go(current + 1) } else go(current + 1)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ComputerRole(api: Api, nav: Nav, joining: Boolean, member: JSONObject?,
                         select: (Boolean) -> Unit, joined: (JSONObject) -> Unit) {
    if (member != null) {
        Text("This computer is a member of the hub at ${member.optString("hubUrl")}. Agents and chat live on the hub; this computer runs the work it is given.")
        return
    }
    Text("Is this your main Conclave computer, or an extra one that works for it?", style = MaterialTheme.typography.bodyLarge)
    val choices = listOf(
        "Main computer (hub)" to "Keeps your workspaces, agents, memory and chat. Pick this if it is your first or only Conclave computer.",
        "Extra computer (joins a hub)" to "Runs agent work for a hub you already set up, for example a machine with a big GPU. You need a member token from the hub (hub setup, step Computers).",
    )
    choices.forEachIndexed { index, (label, description) ->
        val active = joining == (index == 1)
        Surface(shape = Web.panel, border = BorderStroke(1.dp, if (active) Web.accent else Web.border),
            color = if (active) Web.surface2 else Web.surface) {
            Row(Modifier.fillMaxWidth().selectable(active, role = Role.RadioButton) { select(index == 1) }.padding(16.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                RadioButton(active, onClick = null)
                Column { Strong(label); Meta(description) }
            }
        }
    }
    if (joining) {
        var address by remember { mutableStateOf("") }
        var token by remember { mutableStateOf("") }
        WorkBox {
            Section("Join the hub")
            WorkField("Hub address", address, hint = "http://hub-pc:3155") { address = it }
            SecretField("Member token", token) { token = it }
            WithWorkActions(nav) { state, run ->
                WorkButton("Join hub", enabled = !state.busy && address.isNotBlank() && token.isNotBlank()) {
                    run {
                        val result = JSONObject(api.put("api/member", json("hubUrl" to address.trim(), "token" to token.trim())))
                        token = ""
                        joined(result)
                    }
                }
            }
        }
    }
}

@Composable
private fun SecretField(label: String, value: String, change: (String) -> Unit) {
    OutlinedTextField(value, change, label = { Text(label) }, singleLine = true,
        shape = Web.control, modifier = Modifier.fillMaxWidth(), visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
}

@Composable
internal fun CodingAgentsForm(api: Api, nav: Nav, admin: Boolean) {
    val clis = workData(nav, api) { api.get("api/clis").rows().filter { it.optString("kind") == "agent" } }
    val usage = if (admin) workData(nav, api) {
        api.get("api/agents/usage").rows().associateBy { it.optString("source") }
    }.value.orEmpty() else emptyMap()
    Text("Coding agents found on this computer. Each one signs in by itself; Conclave never stores or sends their logins.",
        style = MaterialTheme.typography.bodyLarge)
    clis.error?.let { ErrorBanner(it) }
    val list = clis.value
    if (list == null && clis.error == null) Meta("Checking…")
    if (!list.isNullOrEmpty()) WorkBox {
        list.forEachIndexed { i, c ->
            if (i > 0) HorizontalDivider(color = Web.border)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(c.optString("label"), Modifier.weight(1f))
                if (c.optBoolean("installed")) {
                    Meta("Installed", Web.ok)
                    usage[c.id()]?.let { reading ->
                        Meta(listOfNotNull(
                            if (reading.has("remainingPct")) "${reading.optDouble("remainingPct").toInt()}% left" else "No reading",
                            reading.str("note"),
                        ).joinToString(" · "))
                    }
                } else Meta(listOfNotNull("Not installed", c.str("installCommand")).joinToString(" · "))
            }
        }
    }
    Meta("Installing is up to you: run the command in a terminal, then come back.")
}

@Composable
internal fun ModelsForm(api: Api, nav: Nav) {
    val models = workData(nav, api) { api.get("api/model-endpoints").rows() }
    Text("Optional. Extra models for agents that should not use your paid plans.", style = MaterialTheme.typography.bodyLarge)
    models.error?.let { ErrorBanner(it) }
    val list = models.value.orEmpty()
    if (list.isNotEmpty()) WorkBox {
        list.forEach { model ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Strong(model.optString("label"))
                Meta("${model.optJSONArray("models")?.length() ?: 0} models")
            }
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        EndpointForm(api, nav, Modifier.weight(1f), "OpenRouter (free models)",
            "The key is sent only to openrouter.ai. Only free models are used.", "OpenRouter API key", "", true,
            models::reload) { key ->
            json("id" to "openrouter", "label" to "OpenRouter (free models)", "baseUrl" to "https://openrouter.ai/api",
                "apiKey" to key, "authStyle" to "bearer", "freeModelsOnly" to true)
        }
        EndpointForm(api, nav, Modifier.weight(1f), "Local model server",
            "llama.cpp, llama-swap, Ollama or any OpenAI-compatible server on your network.", "Address",
            "http://127.0.0.1:8080", false, models::reload) { address ->
            json("id" to "local-llama", "label" to "Local model", "baseUrl" to address.trimEnd('/').removeSuffix("/v1"))
        }
    }
}

@Composable
private fun EndpointForm(api: Api, nav: Nav, modifier: Modifier, title: String, intro: String, label: String,
                         initial: String, secret: Boolean, reload: () -> Unit, body: (String) -> JSONObject) {
    var value by remember { mutableStateOf(initial) }
    WorkBox(modifier) {
        Section(title)
        Meta(intro)
        if (secret) SecretField(label, value) { value = it } else WorkField(label, value) { value = it }
        WithWorkActions(nav) { state, run ->
            WorkButton(if (state.busy) "Saving…" else "Save and find models", enabled = value.isNotBlank() && !state.busy) {
                run {
                    val host = body(value.trim())
                    val saved = try {
                        api.post("api/model-endpoints", host)
                        "Saved"
                    } catch (e: ApiFailure) {
                        if (e.code != "ALREADY_EXISTS") throw e
                        "Already saved"
                    }
                    try {
                        val count = JSONObject(api.post("api/model-endpoints/${enc(host.id())}/discover-models"))
                            .optJSONArray("models")?.length() ?: 0
                        if (secret) value = ""
                        state.status = "$saved. $count model${if (count == 1) "" else "s"} found."
                    } finally {
                        reload()
                    }
                }
            }
        }
    }
}

@Composable
internal fun MemberComputerForm(api: Api, nav: Nav) {
    val members = workData(nav, api) { api.get("api/hub/members").rows() }
    Text("This computer is the hub. Optional: let other computers join it and run agent work. You can do this later too.",
        style = MaterialTheme.typography.bodyLarge)
    members.error?.let { ErrorBanner(it) }
    val list = members.value.orEmpty()
    if (list.isNotEmpty()) WorkBox {
        list.forEach { member ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Strong(member.optString("name"))
                Meta(member.id())
            }
        }
    }
    AddComputer(api, nav, members::reload, title = "Add a member computer", submit = "Create its token")
}
