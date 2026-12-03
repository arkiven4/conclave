package dev.conclave

import org.json.JSONArray
import org.json.JSONObject

/** Conclave's data, as the web UI reads it (the src/agents stores). Unknown fields are ignored. */

data class Agent(val id: String, val name: String, val role: String, val cli: String, val sources: List<Pair<String, String>> = emptyList(), val avatar: String = "", val background: String? = null, val host: String? = null, val chain: List<Triple<String, String, String>> = emptyList())

data class Workspace(val id: String, val name: String, val lead: String?, val agents: List<String>, val freeMode: Boolean, val host: String = "local", val caseName: String = "", val sensitive: Boolean = false, val noFreeCloudTiers: Boolean = false, val logo: WorkspaceLogo = WorkspaceLogo.Initials)

/** A channel or a DM (`dm-<agentId>`). */
data class Channel(val id: String, val label: String, val topic: String, val agentId: String?, val archived: Boolean = false, val avatar: String = "")

data class Attachment(val name: String, val path: String, val mime: String = "", val size: Long = 0)

data class ChatAuthor(val id: String, val name: String, val kind: String)

data class Message(
    val id: String,
    val ts: Long,
    val channel: String,
    val thread: String?,
    val authorName: String,
    val authorKind: String,
    val text: String,
    val files: List<Attachment>,
    val replies: Int,
    val authorId: String,
    val deleted: Boolean,
    val pinned: Boolean,
    val editedAt: Long,
    val history: List<Pair<Long, String>>,
    val reactions: Map<String, List<String>>,
    val taskId: String?,
    val priority: String?,
    val requestAck: Boolean,
    val acks: List<String>,
    val replyAuthors: List<String>,
    val repliesLastTs: Long,
    val replyPeople: List<ChatAuthor> = emptyList(),
)

data class Turn(val by: String, val round: Int, val text: String, val pass: Boolean, val skipped: String?, val ts: Long = 0)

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
    val queue: List<String> = emptyList(),
    val notes: List<String> = emptyList(),
    val shared: String? = null,
    val nextPick: String? = null,
    val createdAt: Long = 0,
    val startedAt: Long? = null,
    val updatedAt: Long = 0,
    val startAt: Long? = null,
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

internal fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { getString(it) }
internal fun <T> JSONArray?.objects(f: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else (0 until length()).map { f(getJSONObject(it)) }
internal fun JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).ifEmpty { null }

object Parse {
    fun agents(json: String) = JSONArray(json).objects {
        val cliChain = it.optJSONArray("cliChain")
        val chain = cliChain.objects { cli ->
            Triple(cli.optString("cli"), cli.optString("endpoint"), cli.optString("model"))
        }.ifEmpty {
            listOf(Triple(it.optString("preferredCli"), "", it.optString("preferredModel")))
        }
        Agent(it.getString("id"), it.optString("name", it.getString("id")), it.optString("role"), it.optString("preferredCli"),
            cliChain.objects { cli -> cli.optString("cli") to cli.optString("endpoint", cli.optString("cli")) }
                .ifEmpty { listOf(it.optString("preferredCli") to it.optString("preferredCli")) },
            it.optString("avatar"), it.str("background"), it.str("host"), chain)
    }

    fun workspace(o: JSONObject): Workspace {
        val logo = o.optJSONObject("logo")
        return Workspace(o.getString("id"), o.optString("name"), o.str("lead"), o.optJSONArray("agents").strings(),
            o.optBoolean("freeMode"), o.optString("host", "local"), o.optString("caseName"), o.optBoolean("sensitive"),
            o.optBoolean("noFreeCloudTiers"),
            parseWorkspaceLogo(logo?.str("kind"), logo?.str("icon"), logo?.str("color"), logo?.str("hash")))
    }

    fun workspaces(json: String) = JSONArray(json).objects(::workspace)

    fun channels(json: String): List<Channel> {
        val o = JSONObject(json)
        return o.optJSONArray("channels").objects { Channel(it.getString("id"), "#" + it.optString("name", it.getString("id")), it.optString("topic"), null, it.optBoolean("archived")) } +
            o.optJSONArray("dms").objects { Channel(it.getString("id"), it.optString("name"), "", it.optString("agentId"), avatar = it.optString("avatar")) }
    }

    fun message(o: JSONObject) = Message(
        id = o.getString("id"),
        ts = o.optLong("ts"),
        channel = o.optString("channel"),
        thread = o.str("thread"),
        authorName = o.optJSONObject("author")?.optString("name").orEmpty(),
        authorKind = o.optJSONObject("author")?.optString("kind").orEmpty(),
        text = o.optString("text"),
        files = o.optJSONArray("files").objects { Attachment(it.optString("name"), it.optString("path"), it.optString("mime"), it.optLong("size")) },
        replies = o.optJSONObject("replies")?.optInt("count") ?: 0,
        authorId = o.optJSONObject("author")?.optString("id").orEmpty(),
        deleted = o.optBoolean("deleted"),
        pinned = o.optBoolean("pinned"),
        editedAt = o.optLong("editedAt"),
        history = o.optJSONArray("history").objects { it.optLong("at") to it.optString("text") },
        reactions = o.optJSONObject("reactions")?.let { r -> r.keys().asSequence().associateWith { r.optJSONArray(it).strings() } }.orEmpty(),
        taskId = o.str("taskId"),
        priority = o.str("priority"),
        requestAck = o.optBoolean("requestAck"),
        acks = o.optJSONArray("acks").strings(),
        repliesLastTs = o.optJSONObject("replies")?.optLong("lastTs") ?: 0L,
        replyAuthors = o.optJSONObject("replies")?.optJSONArray("authors").objects { it }
            .filter { it.optString("kind") == "human" }.map { it.optString("id") },
        replyPeople = o.optJSONObject("replies")?.optJSONArray("authors").objects {
            ChatAuthor(it.optString("id"), it.optString("name"), it.optString("kind"))
        },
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
            Turn(it.optString("by"), it.optInt("round"), it.optString("text"), it.optBoolean("pass"), it.str("skipped"), it.optLong("ts"))
        },
        summary = o.optString("summary"),
        decisions = o.optJSONArray("decisions").strings(),
        endedReason = o.str("endedReason"),
        queue = o.optJSONArray("queue").strings(),
        notes = o.optJSONObject("notes")?.keys()?.asSequence()?.toList().orEmpty(),
        shared = o.str("shared"),
        nextPick = o.str("nextPick"),
        createdAt = o.optLong("createdAt"),
        startedAt = if (o.isNull("startedAt")) null else o.optLong("startedAt"),
        updatedAt = o.optLong("updatedAt"),
        startAt = if (o.isNull("startAt")) null else o.optLong("startAt"),
    )

    fun meetings(json: String) = JSONArray(json).objects(::meeting)
}
