package dev.conclave

import org.json.JSONArray
import org.json.JSONObject

/** Conclave's data, as the web UI reads it (the src/agents stores). Unknown fields are ignored. */

data class Agent(val id: String, val name: String, val role: String, val cli: String)

data class Workspace(val id: String, val name: String, val lead: String?, val agents: List<String>, val freeMode: Boolean, val host: String = "local")

/** A channel or a DM (`dm-<agentId>`). */
data class Channel(val id: String, val label: String, val topic: String, val agentId: String?)

data class Message(
    val id: String,
    val ts: Long,
    val channel: String,
    val thread: String?,
    val authorName: String,
    val authorKind: String,
    val text: String,
    val files: List<String>,
    val replies: Int,
)

data class Turn(val by: String, val round: Int, val text: String, val pass: Boolean, val skipped: String?)

data class Meeting(
    val id: String,
    val workspace: String,
    val channel: String,
    val topic: String,
    val mode: String,
    val participants: List<String>,
    val moderator: String?,
    val state: String,
    val round: Int,
    val maxRounds: Int,
    val waiting: List<String>,
    val turns: List<Turn>,
    val summary: String,
    val decisions: List<String>,
    val endedReason: String?,
)

val MEETING_MODES = listOf(
    "standup" to "Standup",
    "brainstorm" to "Brainstorm",
    "review" to "Technical review",
    "research" to "Research",
    "planning" to "Planning",
    "debate" to "Debate",
    "free" to "Free",
)

private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { getString(it) }
private fun <T> JSONArray?.objects(f: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else (0 until length()).map { f(getJSONObject(it)) }
private fun JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).ifEmpty { null }

object Parse {
    fun agents(json: String) = JSONArray(json).objects {
        Agent(it.getString("id"), it.optString("name", it.getString("id")), it.optString("role"), it.optString("preferredCli"))
    }

    fun workspace(o: JSONObject) =
        Workspace(o.getString("id"), o.optString("name"), o.str("lead"), o.optJSONArray("agents").strings(), o.optBoolean("freeMode"), o.optString("host", "local"))

    fun workspaces(json: String) = JSONArray(json).objects(::workspace)

    fun channels(json: String): List<Channel> {
        val o = JSONObject(json)
        return o.optJSONArray("channels").objects { Channel(it.getString("id"), "#" + it.getString("id"), it.optString("topic"), null) } +
            o.optJSONArray("dms").objects { Channel(it.getString("id"), it.optString("name"), "", it.optString("agentId")) }
    }

    fun message(o: JSONObject) = Message(
        id = o.getString("id"),
        ts = o.optLong("ts"),
        channel = o.optString("channel"),
        thread = o.str("thread"),
        authorName = o.optJSONObject("author")?.optString("name").orEmpty(),
        authorKind = o.optJSONObject("author")?.optString("kind").orEmpty(),
        text = o.optString("text"),
        files = o.optJSONArray("files").objects { it.optString("name") },
        replies = o.optJSONObject("replies")?.optInt("count") ?: 0,
    )

    /** `{ messages: [...] }` of the messages route. */
    fun messages(json: String) = JSONObject(json).optJSONArray("messages").objects(::message)

    fun meeting(o: JSONObject) = Meeting(
        id = o.getString("id"),
        workspace = o.optString("workspace"),
        channel = o.optString("channel"),
        topic = o.optString("topic"),
        mode = o.optString("mode"),
        participants = o.optJSONArray("participants").strings(),
        moderator = o.str("moderator"),
        state = o.optString("state"),
        round = o.optInt("round"),
        maxRounds = o.optJSONObject("limits")?.optInt("maxRounds") ?: 0,
        waiting = o.optJSONArray("waiting").strings(),
        turns = o.optJSONArray("turns").objects {
            Turn(it.optString("by"), it.optInt("round"), it.optString("text"), it.optBoolean("pass"), it.str("skipped"))
        },
        summary = o.optString("summary"),
        decisions = o.optJSONArray("decisions").strings(),
        endedReason = o.str("endedReason"),
    )

    fun meetings(json: String) = JSONArray(json).objects(::meeting)
}
