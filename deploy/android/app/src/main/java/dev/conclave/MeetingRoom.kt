package dev.conclave

import android.animation.ValueAnimator
import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date
import java.util.Locale

private val stateLabels = mapOf("draft" to "Not started", "running" to "Live", "paused" to "Paused",
    "closing" to "Wrapping up", "ended" to "Ended")

internal val meetingReactions = listOf("👍" to "Thumbs up", "👏" to "Applause", "❤️" to "Love",
    "😂" to "Laugh", "🎉" to "Celebrate", "👀" to "Watching")

private class SpokenLine(val by: String, val text: String, val breath: Boolean, val settle: Boolean)

@Composable
internal fun MeetingScreen(api: Api, live: Live, ws: Workspace, meetingId: String, nav: Nav, foreground: Boolean) {
    val demo = meetingId == "demo"
    val path = "api/meetings/${enc(meetingId)}"
    val scope = rememberCoroutineScope()
    var meeting by remember { mutableStateOf(if (demo) meetingDemo(ws.id) else null) }
    var agents by remember { mutableStateOf(if (demo) demoAgents else emptyMap()) }
    var members by remember { mutableStateOf(ws.agents) }
    val characterAvatar = remember { Regex("character:[a-f0-9]{64}") }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<Any?>(null) }
    var textNotice by remember { mutableStateOf("") }
    fun announce(message: String) { textNotice = message; notice = Any() }
    fun update(next: Meeting) {
        if (next.id == meetingId && next.workspace == ws.id && next.updatedAt >= (meeting?.updatedAt ?: 0)) meeting = next
    }

    var replaying by remember { mutableStateOf(demo) }
    var tab by remember { mutableStateOf(if (demo) "Transcript" else "Chat") }
    var detail by remember { mutableStateOf<String?>(null) }
    var recipient by remember { mutableStateOf("") }
    var pinned by remember { mutableStateOf<String?>(null) }
    var pinEvent by remember { mutableIntStateOf(0) }
    var focus by remember { mutableStateOf(false) }
    var stagePin by remember { mutableStateOf<RoomStage?>(null) }
    var focusMessage by remember { mutableIntStateOf(0) }
    var editing by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var help by remember { mutableStateOf(false) }
    var confirmation by remember { mutableStateOf<String?>(null) }
    var exit by remember { mutableStateOf(false) }
    var reaction by remember { mutableStateOf<JSONObject?>(null) }
    var sessions by remember { mutableStateOf<Map<String, SessionInfo>>(emptyMap()) }
    var approvals by remember { mutableStateOf<Set<String>>(emptySet()) }
    var activity by remember { mutableStateOf<MeetingActivityFeed>(MeetingActivityFeed()) }
    var pending by remember { mutableStateOf<List<SpokenLine>>(emptyList()) }
    var shownLine by remember { mutableStateOf<SpokenLine?>(null) }
    var language by remember { mutableStateOf(Locale.getDefault().toLanguageTag()) }
    var liveSound by remember { mutableStateOf(api.deviceText("meetingMuted") == "0") }
    var replaySound by remember { mutableStateOf(false) }
    val sound = if (replaying) replaySound else liveSound

    LaunchedEffect(meetingId, live.generation) {
        if (demo) return@LaunchedEffect
        coroutineScope {
            launch {
                apiAttempt(nav, { error = it }) {
                    val loaded = Parse.meeting(JSONObject(api.get(path)))
                    if (loaded.workspace != ws.id) kotlin.error("Meeting not found.")
                    if (meeting == null && loaded.state == "ended") {
                        replaying = true
                        tab = "Transcript"
                    }
                    update(loaded)
                }
            }
            launch { apiAttempt(nav, {}) { agents = Parse.agents(api.get("api/agents")).associateBy(Agent::id) } }
            launch { apiAttempt(nav, {}) { members = Parse.workspace(JSONObject(api.get("api/workspaces/${enc(ws.id)}"))).agents } }
        }
    }
    LaunchedEffect(api) {
        apiAttempt(nav, {}) {
            JSONObject(api.get("api/conclave/profile")).optJSONObject("profile")?.str("language")?.let { language = it }
        }
    }
    LaunchedEffect(meetingId) {
        if (demo) return@LaunchedEffect
        live.events.collect { (event, data) ->
            when (event) {
                "agent:meeting" -> data.optJSONObject("meeting")?.let {
                    if (it.optString("id") == meetingId && it.optString("workspace") == ws.id) update(Parse.meeting(it))
                }
                "agent:meetingReaction" -> if (data.optString("mid") == meetingId) reaction = data
                "agent:meetingActivity" -> if (data.optString("mid") == meetingId) activity = activity.merge(data)
            }
        }
    }
    LaunchedEffect(notice) { if (notice != null) { delay(4000); notice = null } }
    LaunchedEffect(reaction) { if (reaction != null) { delay(2600); reaction = null } }

    fun act(action: String, body: JSONObject = JSONObject(), done: (Boolean) -> Unit = {}) {
        scope.launch {
            error = null
            val success = apiAttempt(nav, { error = it }) {
                val result = JSONObject(api.post("$path/$action", body))
                if (action != "react") update(Parse.meeting(result))
                true
            }
            done(success == true)
        }
    }

    val m = meeting
    if (m == null) {
        Column(Modifier.padding(20.dp)) {
            OutlineButton(nav::pop) { Text("Back to chat") }
            Text(error ?: "Loading…", color = if (error == null) Web.muted else Web.errorInk)
        }
        return
    }
    val ended = m.state == "ended"
    val participantIds = m.participants
    fun name(id: String): String = if (id == "human") "You" else agents[id]?.name ?: id

    LaunchedEffect(participantIds, ended, foreground) {
        if (ended || !foreground) return@LaunchedEffect
        while (true) {
            sessions = coroutineScope {
                participantIds.map { id -> async {
                    id to apiAttempt(nav, {}) {
                        val data = JSONObject(api.get("api/workspaces/${enc(ws.id)}/agents/${enc(id)}/session"))
                        SessionInfo(data.optString("sessionId"), name(id), "", "", data.optBoolean("working"), "")
                    }
                } }.awaitAll().mapNotNull { (id, session) -> session?.let { id to it } }.toMap()
            }
            delay(4000)
        }
    }
    LaunchedEffect(ended, foreground) {
        if (ended || !foreground) return@LaunchedEffect
        while (true) {
            apiAttempt(nav, {}) {
                approvals = JSONObject(api.get("api/approvals")).optJSONArray("approvals").objects { it }
                    .filter { it.optString("kind") != "idle" }.map { it.optString("sessionId") }.toSet()
            }
            delay(5000)
        }
    }
    LaunchedEffect(ended, foreground, live.generation) {
        if (ended || !foreground || live.generation == 0) return@LaunchedEffect
        try {
            while (true) {
                val previous = activity
                val result = apiAttempt(nav, {}) { api.meetingActivity(meetingId, true) }
                if (result != null && result != "null" && previous === activity)
                    activity = MeetingActivityFeed().merge(JSONObject(result))
                delay(15000)
            }
        } finally {
            withContext(NonCancellable) { runCatching { api.meetingActivity(meetingId, false) } }
        }
    }

    var previousMeeting by remember { mutableStateOf(m) }
    LaunchedEffect(m) {
        val previous = previousMeeting
        previousMeeting = m
        if (!replaying) {
            val gone = previous.participants - m.participants.toSet()
            if (gone.isNotEmpty()) announce(gone.joinToString(transform = ::name) + " left the meeting.")
            if (ended && previous.state != "ended") announce("The meeting has ended.")
            val fresh = m.turns.drop(previous.turns.size).filter { it.by in m.participants }.flatMap { turn ->
                val lines = turn.speechLines()
                lines.mapIndexed { i, line -> SpokenLine(turn.by, line, i == 0, i == lines.lastIndex) }
            }
            if (fresh.isNotEmpty()) {
                val next = pending + fresh
                pending = if (pending.isNotEmpty() && next.size > 40) listOf(next.first()) + next.takeLast(39) else next.take(40)
            }
        }
    }
    val reduced = remember(foreground) { !ValueAnimator.areAnimatorsEnabled() }
    val line = pending.firstOrNull()
    val speakerInRoom = line != null && line.by in participantIds
    LaunchedEffect(line, foreground, replaying, speakerInRoom) {
        shownLine = null
        if (line == null || replaying || !foreground) return@LaunchedEffect
        if (line.by in participantIds) {
            if (line.breath && !reduced) delay(BREATH_MS)
            shownLine = line
            delay(lineDuration(line.text))
            shownLine = null
            if (line.settle && !reduced) delay(SETTLE_MS)
        }
        pending = pending.drop(1)
    }
    LaunchedEffect(ended, line, replaying) {
        if (ended && line == null && !replaying) {
            if (!reduced) delay(5300)
            exit = true
        }
    }
    LaunchedEffect(pinEvent, replaying) {
        if (pinEvent > 0 && !replaying) { delay(25000); pinned = null }
    }
    fun spotlight(id: String) {
        pinned = if (replaying && pinned == id) null else id
        pinEvent++
    }

    val replay = remember(m, ended) { if (ended) buildReplay(m) else null }
    var position by remember { mutableLongStateOf(0L) }
    var playing by remember { mutableStateOf(false) }
    var speed by remember { mutableIntStateOf(1) }
    var revision by remember { mutableLongStateOf(1L) }
    var commandAt by remember { mutableLongStateOf(0L) }
    fun sendReplayControl() { commandAt = position; revision++ }
    fun seek(at: Long) {
        position = at.coerceIn(0, replay?.duration ?: 0)
        playing = false
        sendReplayControl()
    }
    LaunchedEffect(replay, playing, speed, foreground) {
        if (!playing || !foreground || replay == null) return@LaunchedEffect
        var previous = SystemClock.elapsedRealtime()
        while (position < replay.duration) {
            delay(40)
            val now = SystemClock.elapsedRealtime()
            position = (position + (now - previous) * speed).coerceAtMost(replay.duration)
            previous = now
        }
        playing = false
        sendReplayControl()
    }
    val cue = if (replaying) replay?.cueAt(position) else null

    val participants = if (replaying) replay?.participants.orEmpty() else participantIds
    val speechBy = if (replaying) cue?.takeIf { it.phase != MeetingCue.Phase.Breath }?.by else shownLine?.by
    val speechText = if (replaying) cue?.takeIf { it.phase != MeetingCue.Phase.Breath }?.text else shownLine?.text
    val speaker = if (replaying) cue?.takeIf { it.phase != MeetingCue.Phase.Caption }?.by
        else shownLine?.by ?: m.waiting.firstOrNull().takeIf { m.state in setOf("running", "closing") }
    val statuses = participants.associateWith { id ->
        val session = sessions[id]
        val feed = activity.agents[id]
        if (replaying) {
            val last = replay?.lastTurn(id, position)
            tileStatus("paused", last?.round ?: 0, last, false, false, SessionInfo(id, "", "", "", false, ""),
                false, id == speaker, false)
        } else tileStatus(m.state, m.round, m.turns.lastOrNull { it.by == id }, id in m.queue, id in m.waiting, session,
            feed?.optBoolean("needsApproval") == true || (session != null && session.id.isNotEmpty() && session.id in approvals),
            id == shownLine?.by, !ended && feed?.optJSONObject("active") != null)
    }
    val urgent = participants.sortedBy { statuses.getValue(it).mood.ordinal }
    val needs = if (ended) "" else urgent.mapNotNull { id ->
        when (statuses[id]?.mood) {
            TileMood.Needs -> "${name(id)} · approval"
            TileMood.Stuck -> "${name(id)} · stalled"
            else -> null
        }
    }.joinToString(" / ")
    val shared = m.shared?.let(sessions::get)?.takeIf { !ended && it.id.isNotEmpty() }
    val stage = meetingStageView(m, activity, sessions, stagePin, shared, foreground)
    val selected = pinned?.takeIf { it in participants }
    val highlight = selected ?: speaker ?: participants.firstOrNull().takeIf { focus }
    val first = selected ?: stage?.agent ?: highlight
    val order = if (exit && !replaying) emptyList() else listOfNotNull(first?.takeIf { it in participants }) + participants.filterNot { it == first }

    var visibleTiles by remember { mutableStateOf(emptyList<String>()) }
    val quality = remember(api.appearanceRevision) { api.deviceText("characterQuality") ?: "high" }
    val cameraIds = order.filter { it in visibleTiles && agents[it]?.avatar?.matches(characterAvatar) == true &&
        (!replaying || it in m.participants || it in members) }
    val replayControl = if (replaying) ReplayControl(commandAt, playing, speed, revision) else null
    val latestReplay = rememberUpdatedState(replayControl?.copy(positionMs = position))
    val frames = meetingCameras(api, meetingId, foreground && !demo && !reduced && quality != "avatar" && (!ended || replaying),
        cameraIds, if (quality == "low") 5 else 12, replayControl, latestReplay)

    fun share(id: String?) {
        act("share", if (id == null) JSONObject() else json("agentId" to id)) { if (it) stagePin = null }
    }
    fun leave() {
        if (nav.canGoBack) nav.pop()
        if (nav.current != Screen.Space(ws, m.channel)) {
            val current = nav.current as? Screen.Space
            if (current?.ws?.id == ws.id) nav.replace(Screen.Space(ws, m.channel))
            else nav.push(Screen.Space(ws, m.channel))
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
        val wide = maxWidth > 900.dp
        val roomy = maxWidth > 760.dp
        var panel by remember { mutableStateOf(wide || demo) }
        var list by remember { mutableStateOf(maxWidth > 760.dp) }
        fun showTab(value: String) {
            if (panel && tab == value) panel = false else { tab = value; panel = true }
        }
        fun openReplay() {
            pinned = null
            pending = emptyList()
            tab = "Transcript"
            replaying = true
        }
        fun playPause() {
            if (replay?.entries.isNullOrEmpty()) return
            if (!playing && position >= (replay?.duration ?: 0)) position = 0
            playing = !playing
            sendReplayControl()
        }
        val toggleSound = {
            if (replaying) replaySound = !replaySound else {
                liveSound = !liveSound
                api.saveDeviceText("meetingMuted", if (liveSound) "0" else "1")
            }
        }
        MeetingShortcuts(nav, help || confirmation != null, playing = { if (replaying) playPause() else when (m.state) {
            "running" -> act("pause")
            "paused" -> act("resume")
            else -> Unit
        } }, sound = null, transcript = { showTab("Transcript") },
            recap = if (ended) ({ showTab("Recap") }) else null, agents = { list = !list }, focus = { focus = !focus },
            step = { delta ->
                if (urgent.isNotEmpty() && order.isNotEmpty()) {
                    val index = (highlight?.let(urgent::indexOf) ?: -1).let { if (it < 0 && delta < 0) 0 else it }
                    spotlight(urgent[(index + delta + urgent.size) % urgent.size])
                }
            }, help = { help = true }, editing = editing || stage?.kind == "live")

        Column(Modifier.fillMaxSize().background(Web.surface)) {
            MeetingHeader(m, ws.name, ::name, replaying, participants.size, foreground, demo, ::leave)
            if (needs.isNotEmpty()) Text("Needs you · $needs", Modifier.fillMaxWidth().background(Web.errorFill).padding(10.dp), color = Web.errorInk)
            error?.let { Text(it, Modifier.fillMaxWidth().background(Web.errorFill).padding(10.dp), color = Web.errorInk) }
            if (replaying || (ended && m.endedReason != null)) Text(if (replaying) REPLAY_SOURCE else "Ended: ${m.endedReason}.",
                Modifier.fillMaxWidth().background(Web.surface2).padding(start = 20.dp, top = 10.dp), color = Web.muted, style = webText(13))
            Row(Modifier.weight(1f).fillMaxWidth().background(Web.surface2)) {
                if (list && roomy) {
                    LazyColumn(Modifier.width(170.dp).fillMaxHeight().background(Web.surface).padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        item { Text("Agents", style = webText(14, FontWeight.Bold)) }
                        items(urgent, key = { it }) { id ->
                            MeetingSmall(name(id), { spotlight(id) }, selected == id, Modifier.fillMaxWidth(),
                                trailing = statuses[id]?.label)
                        }
                    }
                    VerticalDivider(color = Web.border)
                }
                if (wide || !panel) Column(Modifier.weight(1f).fillMaxHeight().padding(horizontal = 20.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    if (speechBy != null && speechText != null) Text(buildAnnotatedString {
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(name(speechBy)) }
                        append("  ")
                        append(speechText)
                    }, Modifier.fillMaxWidth().background(Web.surface, Web.panel).padding(horizontal = 10.dp, vertical = 6.dp),
                        maxLines = 3, overflow = TextOverflow.Ellipsis, style = webText(13), color = Web.text)
                    else Spacer(Modifier.height(0.dp))
                    if (stage != null) MeetingStage(api, nav, stage, shared, activity.tasks, ::name, Modifier.weight(1f),
                        foreground, stagePin != null, { stagePin = it }, stop = { share(null) })
                    if (exit && !replaying) MeetingEnded(m, Modifier.weight(1f))
                    MeetingGallery(order, stage != null, focus, Modifier.then(if (stage != null || (exit && !replaying)) Modifier else Modifier.weight(1f)),
                        visible = { visibleTiles = it }) { id, compact, modifier ->
                        val image = frames[id]?.takeIf { id in cameraIds && it.revision == (replayControl?.revision ?: 0L) }
                        MeetingTile(api, id, agents[id], statuses.getValue(id), compact, demo, m.moderator == id,
                            id == speaker || id == highlight, id == m.shared && shared != null,
                            image?.bitmap, if (id == speaker) speechText else null,
                            if (ended || replaying) "" else activityStatus(activity, m, id, statuses[id], ::name),
                            modifier, pinned = selected == id, replaying = replaying, terminal = sessions[id]?.id?.isNotEmpty() == true,
                            ended = ended, onPin = { spotlight(id) }, onActivity = { detail = id; tab = "Activity"; panel = true },
                            onTerminal = { share(id.takeUnless { shared != null && m.shared == id }) },
                            onNote = { recipient = id; tab = "Chat"; panel = true; focusMessage++ })
                    }
                } else SideEffect { visibleTiles = emptyList() }
                if (panel) {
                    if (wide) VerticalDivider(color = Web.border)
                    MeetingPanel(m, tab, { tab = it }, replaying, replay, ::name, detail, activity, statuses, recipient,
                        { recipient = it }, ::seek, ::announce, Modifier.then(if (wide) Modifier.width(360.dp) else Modifier.weight(1f)),
                        focusMessage, { editing = it }, draft, { draft = it }, sending, send = { message, to ->
                            if (!sending) {
                                sending = true
                                val body = json("text" to message)
                                if (to.isNotEmpty()) body.put("to", to)
                                act("instruct", body) { success ->
                                    sending = false
                                    if (success) draft = ""
                                }
                            }
                        })
                }
            }
            MeetingTools(ended, replaying, sound, list, focus, panel, tab, toggleSound, { list = !list },
                { focus = !focus }, ::showTab, { help = true }) { act("react", json("emoji" to it)) }
            MeetingFooter(m, panel, replaying, replay, position, playing, speed, members, sessions, shared != null,
                ::name, { panel = !panel }, ::openReplay, ::playPause, ::seek,
                { speed = it; sendReplayControl() }, { confirmation = it }, { stagePin = RoomStage("tasks") },
                { share(null) }, { share(it) },
                { action, body -> act(action, body) })
        }
        if (notice != null || reaction != null) Column(Modifier.align(Alignment.BottomCenter).padding(bottom = 118.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            if (notice != null) Text(textNotice, Modifier.background(Web.chrome, Web.row).padding(10.dp), color = Color.White)
            reaction?.str("emoji")?.let { EmojiNotice(it) }
        }
        if (help) MeetingHelp { help = false }
        confirmation?.let { action ->
            ConfirmWork(if (action == "end") "End the meeting for everyone?" else "Emergency stop: stop every agent now?",
                if (action == "end") "End meeting" else "Emergency stop", { confirmation = null }) {
                confirmation = null
                if (action == "end") act("end")
                else scope.launch {
                    apiAttempt(nav, { error = it }) {
                        api.post("api/agents/estop", json("on" to true, "reason" to "meeting: ${m.topic}"))
                        api.estopRevision++
                        act("pause")
                    }
                }
            }
        }
    }
}

@Composable
private fun MeetingHeader(m: Meeting, workspace: String, name: (String) -> String, replaying: Boolean,
                          count: Int, foreground: Boolean, demo: Boolean, leave: () -> Unit) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(foreground, m.startedAt, m.state) {
        if (foreground && m.startedAt != null && m.state != "ended") while (true) {
            now = System.currentTimeMillis()
            delay(1000)
        }
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.size(10.dp).background(when (m.state) {
            "running" -> Web.ok
            "paused", "closing" -> Web.accent
            else -> Web.muted
        }, CircleShape))
        Column(Modifier.weight(1f)) {
            Text(m.topic, style = webText(17, FontWeight.Bold), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Meta(listOfNotNull(workspace.takeUnless { demo }, modeLabel(m.mode), if (replaying) "Replay" else stateLabels[m.state],
                "round ${m.round} of ${m.maxRounds}".takeIf { m.round > 0 && !replaying },
                m.moderator?.let { "moderator ${name(it)}" }).joinToString(" · "))
        }
        MeetingPill { WebIcon(MeetingIcon.People, Web.text, Modifier.size(16.dp)); Text("$count", style = webText(13, FontWeight.SemiBold)) }
        if (m.state != "ended") m.startedAt?.let { start ->
            MeetingPill {
                Box(Modifier.size(8.dp).background(if (m.state == "running") Web.error else Web.muted, CircleShape))
                val elapsed = (now - start).coerceAtLeast(0)
                val hours = elapsed / 3600000
                Text(if (hours == 0L) replayTime(elapsed) else "$hours:${replayTime(elapsed % 3600000).padStart(5, '0')}",
                    style = webText(13, FontWeight.SemiBold))
            }
        }
        MeetingSmall(if (demo) "Back to chat" else "Back to #${m.channel}", leave)
    }
    HorizontalDivider(color = Web.border)
}

@Composable
private fun MeetingPill(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.background(Web.surface2, CircleShape).padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp), content = content)
}

internal fun meetingEmptyText(m: Meeting): String {
    if (m.state != "draft") return "Waiting for the first turn…"
    val at = m.startAt ?: return "Start the meeting to open the first turn."
    val date = Date(at)
    val day = java.text.SimpleDateFormat("EEE", Locale.getDefault()).format(date)
    val time = "$day ${DateFormat.getTimeInstance(DateFormat.SHORT).format(date)}"
    return "Starts by itself $time, or press Start now."
}
