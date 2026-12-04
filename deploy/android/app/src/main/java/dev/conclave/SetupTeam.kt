package dev.conclave

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.net.URI
import org.json.JSONArray
import org.json.JSONObject

private val teamPresets = linkedMapOf(
    "Software" to listOf("lead", "backend", "frontend", "reviewer"),
    "Research" to listOf("lead", "research-methodologist", "training-engineer", "statistician", "paper-writer"),
    "Game" to listOf("lead", "game-director", "gameplay-programmer", "technical-artist", "playtester"),
    "Game Studio" to listOf("game-director", "game-producer", "system-designer", "gameplay-programmer", "qa-lead"),
    "General" to listOf("lead", "scout", "report-writer", "reviewer"),
)
private val teamNames = listOf("Mira", "Arun", "Lena", "Theo", "Nia")

private val tierLabels = linkedMapOf("subscription" to "Subscription", "free" to "Free", "local" to "Local")
private val tierHints = mapOf(
    "subscription" to "Your paid plans. Conclave moves to the next one as quota runs out.",
    "free" to "Free cloud models (OpenRouter, Groq, Google Gemini, NVIDIA Build, OpenCode Zen). Workers only; never run in sensitive workspaces.",
    "local" to "Models on this computer or your network. No quota, only speed.",
)
private val localModelHost = Regex("""^(localhost$|127\.|\[?::1\]?$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.|.*\.local$)""")

// The setup API's agent chain runs endpoint models through this registry entry.
private object SetupCliRegistry {
    fun endpointRunner(installed: List<JSONObject>): String? = installed.find { it.id() == "opencode" }?.id()
}

internal fun freeEndpointModels(baseUrl: String, models: List<String>): List<String> {
    val provider = freeProviderForHost(baseUrl) ?: return emptyList()
    return if (provider.freeModelsOnly) models.filter { it.endsWith(":free") || it == "openrouter/free" } else models
}

internal fun teamChoices(
    clis: List<JSONObject>,
    endpoints: List<JSONObject>,
    zenModels: List<String> = emptyList(),
): Map<String, List<JSONObject>> {
    val installed = clis.filter { it.optString("kind") == "agent" && it.optBoolean("installed") && it.optBoolean("enabled", true) }
    val free = mutableListOf<JSONObject>()
    val local = mutableListOf<JSONObject>()
    val runner = SetupCliRegistry.endpointRunner(installed)
    if (runner != null) {
        for (endpoint in endpoints) {
            val baseUrl = endpoint.optString("baseUrl")
            val host = runCatching { URI(baseUrl).host?.lowercase() }.getOrNull() ?: continue
            val models = endpoint.optJSONArray("models").strings()
            if (freeProviderForHost(baseUrl) != null) {
                for (model in freeEndpointModels(baseUrl, models)) {
                    free.add(json("cli" to runner, "endpoint" to endpoint.id(), "model" to model))
                }
            } else if (endpoint.id() == "local-ollama" || localModelHost.containsMatchIn(host)) {
                for (model in models) {
                    local.add(json("cli" to runner, "endpoint" to endpoint.id(), "model" to model))
                }
            }
        }
        for (model in zenModels) {
            free.add(json("cli" to runner, "model" to model))
        }
    }
    return mapOf("subscription" to installed.map { json("cli" to it.id()) }, "free" to free, "local" to local)
}

internal data class TeamRow(val key: Int, val name: String, val role: String, val tier: String = "subscription")

internal fun changeTeamRow(rows: List<TeamRow>, updated: TeamRow): List<TeamRow> {
    val next = if (updated.role == "lead" && updated.tier == "free") updated.copy(tier = "subscription") else updated
    return rows.map {
        when {
            it.key == next.key -> next
            next.role == "lead" && it.role == "lead" -> it.copy(role = "reviewer")
            else -> it
        }
    }
}

internal class SetupTeamDraft {
    private var nextKey = 0
    var preset by mutableStateOf(teamPresets.keys.first())
        private set
    var rows by mutableStateOf(presetRows(preset))
        private set
    var existing by mutableStateOf<List<JSONObject>?>(null)
    var roles by mutableStateOf<List<JSONObject>>(emptyList())
    var choices by mutableStateOf<Map<String, List<JSONObject>>>(emptyMap())
    private val created = mutableStateMapOf<Int, String>()
    var naming by mutableStateOf<Int?>(null)
    val loaded get() = existing != null
    val canCreate get() = loaded && (existing.orEmpty().isEmpty() || created.isNotEmpty())

    private fun presetRows(preset: String) =
        teamPresets.getValue(preset).mapIndexed { i, role -> TeamRow(nextKey++, teamNames[i], role) }

    fun choose(value: String) { preset = value; rows = presetRows(value) }
    fun add() { rows = rows + TeamRow(nextKey++, "", if (rows.any { it.role == "lead" }) "reviewer" else "lead") }
    fun remove(row: TeamRow) { rows = rows.filterNot { it.key == row.key } }
    fun update(row: TeamRow) {
        if (row.role == "lead" && rows.any { it.role == "lead" && it.key != row.key && locked(it) }) return
        rows = changeTeamRow(rows, row)
    }
    fun locked(row: TeamRow) = created.containsKey(row.key)
    fun hasCreated() = created.isNotEmpty()

    suspend fun create(api: Api) {
        val ordered = rows.sortedByDescending { it.role == "lead" }
        if (ordered.isEmpty()) return
        for (row in ordered.filterNot(::locked)) {
            check(row.name.isNotBlank()) { "Every agent needs a name." }
            check(!(row.role == "lead" && row.tier == "free")) { "${row.name}: the lead cannot use the free tier. Pick another tier." }
            check(!choices[row.tier].isNullOrEmpty()) { "${row.name}: nothing is set up for the ${row.tier} tier. Pick another tier." }
        }
        for (row in ordered.filterNot(::locked)) {
            val name = row.name.trim()
            val chain = choices.getValue(row.tier).take(12)
            val roleKey = if (roles.any { it.id() == row.role }) "roleId" else "role"
            val body = json("name" to name, roleKey to row.role, "preferredCli" to chain.first().getString("cli"),
                "cliChain" to JSONArray(chain), "tier" to if (row.tier == "local") "local" else "premium",
                "avatar" to "${api.deviceText("avatarStyle") ?: avatarStyles.first()}:$name")
            chain.first().str("model")?.takeIf { it.length <= 100 }?.let { body.put("preferredModel", it) }
            created[row.key] = try {
                JSONObject(api.post("api/agents", body)).id()
            } catch (e: ApiFailure) {
                throw IllegalStateException("$name: ${e.message}", e)
            }
        }
        val ids = ordered.map { created.getValue(it.key) }
        val lead = ids.first()
        val org = JSONObject(api.get("api/org"))
        val nodes = org.optJSONObject("nodes") ?: JSONObject()
        ids.forEachIndexed { index, id ->
            val node = nodes.optJSONObject(id) ?: JSONObject()
            node.put("reportsTo", if (index == 0) "human" else lead)
            if (index == 0) node.put("canDelegateTo", JSONArray(ids.drop(1)))
            nodes.put(id, node)
        }
        api.put("api/org", org.put("nodes", nodes))
        existing = ordered.map { row ->
            json("id" to created.getValue(row.key), "name" to row.name.trim(),
                "role" to (roles.find { it.id() == row.role }?.optString("label") ?: row.role))
        }
        created.clear()
    }
}

@Composable
internal fun FirstAgentsForm(api: Api, nav: Nav, team: SetupTeamDraft, busy: Boolean = false) {
    DisposableEffect(team) {
        onDispose { team.naming = null }
    }
    val data = workData(nav, api, team) {
        val agents = api.get("api/agents").rows()
        val zenModels = runCatching {
            JSONObject(api.get("api/model-endpoints/opencode-zen/models")).optJSONArray("models").strings()
        }.getOrElse { emptyList() }
        team.roles = JSONObject(api.get("api/roles")).rows("roles")
        team.choices = teamChoices(api.get("api/clis").rows(), api.get("api/model-endpoints").rows(), zenModels)
        team.existing = agents
        Unit
    }
    WorkResult(data) {
        if (!team.canCreate) {
            Text("You already have a team. Change it later on the Agents page.")
            team.existing.orEmpty().forEach { agent ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    ChatAvatar(api, agent.id(), agent.optString("name"), "agent", agent.optString("avatar"), 36.dp)
                    Strong(agent.optString("name"))
                    Meta(agent.optString("role"))
                }
            }
        } else {
            Text("Start with a small team. The lead plans and hands work to the others. Conclave picks the model for each task inside the agent's tier, by quota left.")
            if (team.choices["subscription"].isNullOrEmpty()) ErrorBanner("No coding agent is installed yet. Go back one step, or skip this one.")
            Choice("Kind of project", team.preset, teamPresets.keys.map { it to it },
                enabled = !busy && team.naming == null && !team.hasCreated(), pick = team::choose)
            Meta("Each role brings its own personality and skills. You can change all of it later.")
            team.rows.forEach { row ->
                key(row.key) {
                    val editable = !busy && !team.locked(row)
                    val role = team.roles.firstOrNull { it.id() == row.role }
                    WorkBox {
                        val nameCells: @Composable RowScope.() -> Unit = {
                            ChatAvatar(api, "", row.name.ifBlank { "r${row.key}" }, "agent", size = 44.dp)
                            Column(Modifier.weight(1.4f)) {
                                WorkField("Name", row.name, enabled = editable) { team.update(row.copy(name = it.take(60))) }
                            }
                            WithWorkActions(nav) { _, run ->
                                GlyphButton(if (team.naming == row.key) "…" else "↻", "Suggest a name",
                                    enabled = editable && team.naming == null) {
                                    team.naming = row.key
                                    run {
                                        try {
                                            val name = JSONObject(api.get("api/conclave/random-name")).getString("name")
                                            team.rows.find { it.key == row.key }?.takeUnless(team::locked)
                                                ?.let { team.update(it.copy(name = name.take(60))) }
                                        } finally {
                                            team.naming = null
                                        }
                                    }
                                }
                            }
                        }
                        val roles = team.roles.map { it.id() to it.optString("label") }
                        val tiers = tierLabels.map { (id, label) ->
                            val suffix = when {
                                id == "free" && row.role == "lead" -> " (workers only)"
                                team.choices[id].isNullOrEmpty() -> " (not set up)"
                                else -> ""
                            }
                            id to (label + suffix)
                        }
                        val selects: @Composable RowScope.() -> Unit = {
                            Box(Modifier.weight(1f)) {
                                Choice("Role", row.role, roles, enabled = editable) { team.update(row.copy(role = it)) }
                            }
                            Box(Modifier.weight(1f)) {
                                Choice("Tier", row.tier, tiers, enabled = editable,
                                    optionEnabled = {
                                        !team.choices[it].isNullOrEmpty() && !(it == "free" && row.role == "lead")
                                    }) { team.update(row.copy(tier = it)) }
                            }
                            GlyphButton("×", "Remove ${row.name.ifBlank { "this agent" }}",
                                enabled = editable && team.naming != row.key) { team.remove(row) }
                        }
                        BoxWithConstraints(Modifier.fillMaxWidth()) {
                            val wide = maxWidth >= 660.dp
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (wide) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                        nameCells()
                                        selects()
                                    }
                                } else {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
                                        content = nameCells)
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
                                        content = selects)
                                }
                            }
                        }
                        Meta(listOfNotNull(role?.str("does"), tierHints[row.tier]).joinToString(" "))
                    }
                }
            }
            if (team.rows.size < 8) WorkButton("+ Add agent", enabled = !busy) { team.add() }
        }
    }
}
