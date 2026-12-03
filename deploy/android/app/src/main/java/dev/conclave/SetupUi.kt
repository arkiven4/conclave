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
import java.net.URI
import org.json.JSONObject

internal data class FreeCloudProvider(
    val id: String,
    val label: String,
    val host: String?,
    val baseUrl: String,
    val keyLabel: String,
    val keyHint: String,
    val freeModelsOnly: Boolean,
    val mayTrain: Boolean,
    val tierLabel: String,
    val intro: String,
    val needsKey: Boolean = true,
)

internal val freeCloudProviders = listOf(
    FreeCloudProvider(
        id = "openrouter",
        label = "OpenRouter (free models)",
        host = "openrouter.ai",
        baseUrl = "https://openrouter.ai/api",
        keyLabel = "OpenRouter API key",
        keyHint = "sk-or-…",
        freeModelsOnly = true,
        mayTrain = true,
        tierLabel = "free tier, prompts may be used for training",
        intro = "Sent only to openrouter.ai. Only free models are used.",
    ),
    FreeCloudProvider(
        id = "groq",
        label = "Groq",
        host = "api.groq.com",
        baseUrl = "https://api.groq.com/openai/v1",
        keyLabel = "Groq API key",
        keyHint = "gsk_…",
        freeModelsOnly = false,
        mayTrain = false,
        tierLabel = "free tier, does not train (ZDR on)",
        intro = "Sent only to api.groq.com/openai/v1. 8,000 tokens/minute limit — Conclave rotates away on 429.",
    ),
    FreeCloudProvider(
        id = "gemini",
        label = "Google Gemini",
        host = "generativelanguage.googleapis.com",
        baseUrl = "https://generativelanguage.googleapis.com/v1beta/openai",
        keyLabel = "Google AI Studio API key",
        keyHint = "AIza…",
        freeModelsOnly = false,
        mayTrain = true,
        tierLabel = "free tier, prompts may be used for training",
        intro = "Sent only to generativelanguage.googleapis.com/v1beta/openai. Free tier via Google AI Studio.",
    ),
    FreeCloudProvider(
        id = "nvidia",
        label = "NVIDIA Build",
        host = "integrate.api.nvidia.com",
        baseUrl = "https://integrate.api.nvidia.com/v1",
        keyLabel = "NVIDIA Build API key",
        keyHint = "nvapi-…",
        freeModelsOnly = false,
        mayTrain = true,
        tierLabel = "free tier, prompts may be used by NVIDIA",
        intro = "Sent only to integrate.api.nvidia.com/v1. Trial free tier on build.nvidia.com.",
    ),
    FreeCloudProvider(
        id = "opencode-zen",
        label = "OpenCode Zen (free models)",
        host = null,
        baseUrl = "",
        keyLabel = "",
        keyHint = "",
        freeModelsOnly = true,
        mayTrain = true,
        tierLabel = "free tier, prompts may be used for training",
        intro = "No API key needed. Free OpenCode Zen models (-free) run through the opencode CLI itself.",
        needsKey = false,
    ),
)

internal fun freeProviderForHost(baseUrl: String): FreeCloudProvider? {
    val host = runCatching { URI(baseUrl).host?.lowercase() }.getOrNull() ?: return null
    return freeCloudProviders.firstOrNull { it.host == host }
}

internal fun isFreeCloudEndpoint(endpoint: JSONObject): Boolean =
    freeProviderForHost(endpoint.optString("baseUrl")) != null

internal fun isFreeCloudBaseUrl(cli: String, baseUrl: String?, model: String): Boolean {
    if (cli == "opencode" && baseUrl.isNullOrBlank() && model.endsWith("-free")) return true
    if (baseUrl.isNullOrBlank()) return false
    val provider = freeProviderForHost(baseUrl) ?: return false
    return if (provider.freeModelsOnly) model.endsWith(":free") || model == "openrouter/free" else true
}

internal fun isFreeModelChoice(cli: String, endpoint: String, model: String, endpointsById: Map<String, JSONObject>): Boolean {
    val baseUrl = if (endpoint.isBlank()) null else endpointsById[endpoint]?.optString("baseUrl")
    return isFreeCloudBaseUrl(cli, baseUrl, model)
}

internal fun isFreeTierChain(chain: List<Triple<String, String, String>>, endpointsById: Map<String, JSONObject>): Boolean =
    chain.isNotEmpty() && chain.all { (cli, endpoint, model) -> isFreeModelChoice(cli, endpoint, model, endpointsById) }

internal fun isFreeTierAgent(agent: Agent, endpointsById: Map<String, JSONObject>): Boolean =
    isFreeTierChain(agent.chain, endpointsById)

internal fun isFreeTierAgentJson(agent: JSONObject, endpointsById: Map<String, JSONObject>): Boolean {
    val arr = agent.optJSONArray("cliChain")
    val chain = if (arr != null && arr.length() > 0) {
        arr.objects { Triple(it.optString("cli"), it.optString("endpoint"), it.optString("model")) }
    } else {
        val cli = agent.optString("preferredCli")
        if (cli.isBlank()) emptyList() else listOf(Triple(cli, "", agent.optString("preferredModel")))
    }
    return isFreeTierChain(chain, endpointsById)
}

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
                                "Models" -> ModelsForm(api, nav, inWizard = true)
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
                                    if (isTeam && (create || !team.loaded)) QuietButton({ go(current + 1) }, enabled = !action.busy) { Text("Skip") }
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
private fun SecretField(label: String, value: String, hint: String = "", enabled: Boolean = true, change: (String) -> Unit) {
    WebField(value, change, label = label, singleLine = true, enabled = enabled,
        placeholder = if (hint.isEmpty()) null else ({ Text(hint) }),
        modifier = Modifier.fillMaxWidth(), visualTransformation = PasswordVisualTransformation(),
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
    WithWorkActions(nav) { state, run ->
        WorkButton(if (state.busy) "Checking…" else "Check again", enabled = !state.busy) {
            run {
                clis.value = api.get("api/clis").rows().filter { it.optString("kind") == "agent" }
                clis.error = null
                state.status = "Coding agents checked."
            }
        }
    }
    if (list == null && clis.error == null) Meta("Checking…")
    if (list?.isEmpty() == true) Meta("No coding agents found. Install one on this computer, then check again.")
    WorkGrid(list.orEmpty()) { c, modifier ->
        WorkBox(modifier) {
            Strong(c.optString("label"))
            if (c.optBoolean("installed")) {
                Meta("Installed", Web.ok)
                usage[c.id()]?.let { reading ->
                    Meta(listOfNotNull(
                        if (reading.has("remainingPct")) "${reading.optDouble("remainingPct").toInt()}% left" else "No reading",
                        reading.str("note"),
                    ).joinToString(" · "))
                }
            } else {
                Meta("Not installed")
                c.str("installCommand")?.let { PlainExcerpt(it) }
            }
        }
    }
    Meta("Installing is up to you: run the command in a terminal, then select Check again.")
}

@Composable
internal fun ModelsForm(api: Api, nav: Nav, inWizard: Boolean = false) {
    val models = workData(nav, api) { api.get("api/model-endpoints").rows() }
    val zen = workData(nav, api) { JSONObject(api.get("api/model-endpoints/opencode-zen/models")) }
    Text("Optional. Extra models for agents that should not use your paid plans. Free cloud tiers are worker-only and never run in sensitive workspaces.",
        style = MaterialTheme.typography.bodyLarge)
    models.error?.let { ErrorBanner(it) }
    if (models.value == null && models.error == null) Meta("Loading…")
    val list = models.value.orEmpty()
    WorkGrid(list) { model, modifier ->
        WorkBox(modifier) {
            Strong(model.optString("label"))
            freeProviderForHost(model.optString("baseUrl"))?.let { Meta(it.tierLabel) }
            val saved = if (model.optBoolean("apiKeySet")) "key saved · " else ""
            Meta("$saved${model.optJSONArray("models")?.length() ?: 0} models")
        }
    }
    val cardItems: List<FreeCloudProvider?> = freeCloudProviders + null
    @Composable
    fun renderCard(provider: FreeCloudProvider?, mod: Modifier) {
        if (provider == null) {
            EndpointForm(api, nav, mod, "Local model server",
                "llama.cpp, llama-swap, Ollama or any OpenAI-compatible server on your network.", "Address",
                "http://127.0.0.1:8080", "http://127.0.0.1:8080", false, inWizard, models::reload) { address ->
                json("id" to "local-llama", "label" to "Local model", "baseUrl" to address.trimEnd('/').removeSuffix("/v1"))
            }
        } else if (provider.needsKey) {
            EndpointForm(api, nav, mod, provider.label, "${provider.tierLabel}. ${provider.intro}",
                provider.keyLabel, "", if (list.any { it.id() == provider.id && it.optBoolean("apiKeySet") })
                    "Key saved (enter new ${provider.keyHint} to replace)" else provider.keyHint,
                true, inWizard, models::reload) { key ->
                json("id" to provider.id, "label" to provider.label, "baseUrl" to provider.baseUrl,
                    "apiKey" to key, "authStyle" to "bearer", "freeModelsOnly" to provider.freeModelsOnly)
            }
        } else {
            ZenModelsCard(api, nav, mod, provider, zen, inWizard)
        }
    }
    WorkGrid(cardItems) { provider, modifier -> renderCard(provider, modifier) }
}

@Composable
private fun ModelNextStep(nav: Nav, secret: Boolean, inWizard: Boolean) {
    val tier = if (secret) "Free" else "Local"
    if (inWizard) Meta("In First agents, choose the $tier tier for a new worker.")
    else {
        Meta("Open Agents and choose the $tier tier when creating a worker. OpenCode must be installed on this computer.")
        WorkButton("Open Agents") { nav.push(Screen.Global(Destination.Agents)) }
    }
}

@Composable
private fun ZenModelsCard(api: Api, nav: Nav, modifier: Modifier, provider: FreeCloudProvider, data: WorkData<JSONObject>, inWizard: Boolean) {
    WorkBox(modifier) {
        Section(provider.label)
        Meta("${provider.tierLabel}. ${provider.intro}")
        WorkResult(data) { value ->
            val models = value.optJSONArray("models").strings()
            when {
                !value.optBoolean("installed") -> Meta("OpenCode CLI is not installed on this computer.")
                models.isEmpty() -> Meta("No -free models reported by opencode models opencode.")
                else -> models.forEach { Meta(it) }
            }
        }
        WithWorkActions(nav) { state, run ->
            var found by remember { mutableStateOf(false) }
            WorkButton(if (state.busy) "Checking…" else "Find models", enabled = !state.busy) {
                found = false
                run {
                    val result = JSONObject(api.get("api/model-endpoints/opencode-zen/models"))
                    val count = result.optJSONArray("models").strings().size
                    state.status = when {
                        !result.optBoolean("installed") -> "Install OpenCode CLI on this computer, then try again."
                        count == 0 -> "No eligible models found. Check which models the provider makes available."
                        else -> "$count free model${if (count == 1) "" else "s"} found."
                    }
                    found = count > 0
                    data.reload()
                }
            }
            if (found) ModelNextStep(nav, secret = true, inWizard = inWizard)
        }
    }
}

@Composable
private fun EndpointForm(api: Api, nav: Nav, modifier: Modifier, title: String, intro: String, label: String,
                         initial: String, hint: String, secret: Boolean, inWizard: Boolean, reload: () -> Unit,
                         body: (String) -> JSONObject) {
    var value by remember { mutableStateOf(initial) }
    var checking by remember { mutableStateOf(false) }
    var found by remember { mutableStateOf(false) }
    WorkBox(modifier) {
        Section(title)
        Meta(intro)
        WithWorkActions(nav) { state, run ->
            if (secret) SecretField(label, value, hint, enabled = !state.busy) { value = it }
            else WorkField(label, value, enabled = !state.busy) { value = it }
            val buttonLabel = when {
                !state.busy -> "Save and find models"
                !checking -> "Saving…"
                secret -> "Checking the key…"
                else -> "Checking the address…"
            }
            WorkButton(buttonLabel, primary = true, enabled = value.isNotBlank() && !state.busy) {
                found = false
                checking = false
                run {
                    val host = body(value.trim())
                    val path = "api/model-endpoints/${enc(host.id())}"
                    val recovery = if (secret) "Check the API key and try again." else "Check the address and try again."
                    try {
                        try {
                            api.post("api/model-endpoints", host)
                        } catch (e: ApiFailure) {
                            if (e.code != "ALREADY_EXISTS") throw e
                            api.put(path, host)
                        }
                        checking = true
                        val count = JSONObject(api.post("$path/discover-models")).getJSONArray("models").length()
                        found = count > 0
                        if (found && secret) value = ""
                        state.status = if (found) {
                            "${if (secret) "Key works" else "Server reachable"}, $count model${if (count == 1) "" else "s"} found."
                        } else "Saved. No eligible models found. Check which models the provider makes available."
                    } catch (e: ApiFailure) {
                        state.error = "${if (checking) "Saved. " else ""}${e.message} $recovery"
                    } catch (_: java.io.IOException) {
                        state.error = "${if (checking) "Saved. " else ""}Connection lost. Check your connection to Conclave and try again."
                    } finally {
                        if (checking) reload()
                    }
                }
            }
        }
        if (found) ModelNextStep(nav, secret, inWizard)
    }
}

@Composable
internal fun MemberComputerForm(api: Api, nav: Nav) {
    val members = workData(nav, api) { api.get("api/hub/members").rows() }
    Text("This computer is the hub. Optional: let other computers join it and run agent work. You can do this later too.",
        style = MaterialTheme.typography.bodyLarge)
    members.error?.let { ErrorBanner(it) }
    val list = members.value.orEmpty()
    if (members.value == null && members.error == null) Meta("Loading…")
    WorkGrid(list) { member, modifier ->
        WorkBox(modifier) {
            Strong(member.optString("name"))
            Meta(member.id())
        }
    }
    AddComputer(api, nav, members::reload, title = "Add a member computer", submit = "Create its token",
        linkToComputers = true)
}
