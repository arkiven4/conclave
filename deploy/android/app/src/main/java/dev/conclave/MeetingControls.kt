package dev.conclave

import android.view.KeyEvent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject

internal object MeetingIcon {
    const val Play = "M7 4.5v15l12-7.5z"
    const val Pause = "M8 5v14M16 5v14"
    const val Next = "M5 5l9 7-9 7zM18 5v14"
    const val Mode = "M4 6h16M4 12h11M4 18h7"
    const val Invite = "M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M8.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M19 8v6M22 11h-6"
    const val Share = "M3 4h18v12H3zM8 20h8M12 16v4M9 10l3-3 3 3M12 7v6"
    const val Chat = "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
    const val Stop = "M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9zM12 8v4M12 16h.01"
    const val End = "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"
    const val Terminal = "M4 17l6-6-6-6M12 19h8"
    const val Note = "M2 6h20v12H2zM22 6l-10 7L2 6"
    const val Pin = "M16 4l4 4-4 3v5l-3 3-4-4-5 5m5-5-4-4 3-3h5z"
    const val People = "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"
}

@Composable
internal fun MeetingSmall(
    label: String, click: () -> Unit, active: Boolean = false, modifier: Modifier = Modifier,
    enabled: Boolean = true, description: String? = null, trailing: String? = null,
) {
    WebButton(click, modifier.then(if (description == null) Modifier else Modifier.semantics { contentDescription = description }),
        enabled, Web.text, if (active) Web.surface2 else Web.surface, if (active) Web.accent else Web.borderStrong,
        Web.smallButtonHeight, PaddingValues(horizontal = 8.dp, vertical = if (trailing == null) 0.dp else 4.dp)) {
        if (trailing == null) Text(label, style = webText(13, FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
        else Column(Modifier.fillMaxWidth()) {
            Text(label, style = webText(13, FontWeight.Bold), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Meta(trailing)
        }
    }
}

@Composable
internal fun MeetingTools(
    ended: Boolean, replaying: Boolean, sound: Boolean, agents: Boolean, focus: Boolean, panel: Boolean, tab: String,
    toggleSound: () -> Unit, toggleAgents: () -> Unit, toggleFocus: () -> Unit, showTab: (String) -> Unit,
    help: () -> Unit, react: (String) -> Unit,
) {
    HorizontalDivider(color = Web.border)
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (!ended) Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            meetingReactions.forEach { (emoji, label) ->
                MeetingSmall(emoji, { react(emoji) }, modifier = Modifier.widthIn(min = 36.dp), description = label)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            MeetingSmall("Agents", toggleAgents, agents)
            MeetingSmall("Focus", toggleFocus, focus)
            if (!replaying) MeetingSmall("Tree", { showTab("Tree") }, panel && tab == "Tree")
            MeetingSmall("Transcript", { showTab("Transcript") }, panel && tab == "Transcript")
            if (ended) MeetingSmall("Recap", { showTab("Recap") }, panel && tab == "Recap")
            MeetingSmall("?", help, modifier = Modifier.widthIn(min = 36.dp), description = "Keyboard shortcuts")
        }
    }
}

@Composable
private fun Tool(label: String, icon: String, active: Boolean = false, danger: Boolean = false, click: () -> Unit) {
    val end = danger && active
    val fill = when {
        end -> Web.error
        active -> Web.accent
        danger -> Web.surface
        else -> Web.surface2
    }
    val ink = if (danger && !end) Web.error else Web.text
    Column(Modifier.widthIn(min = 68.dp).semantics { selected = active && !danger }
        .clickable(role = Role.Button, onClick = click).padding(horizontal = 4.dp, vertical = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.size(44.dp).background(fill, CircleShape)
            .border(1.dp, if (danger) Web.error else if (active) Web.accent else Web.border, CircleShape),
            contentAlignment = Alignment.Center) {
            WebIcon(icon, if (active) Color.White else ink)
        }
        Text(label, color = ink, style = webText(12, FontWeight.SemiBold))
    }
}

@Composable
private fun ToolMenu(label: String, icon: String, title: String, options: List<Pair<String, String>>, selected: String? = null,
                     pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Tool(label, icon, open) { open = true }
        WebMenu(open, { open = false }) {
            Text(title, Modifier.padding(horizontal = 12.dp, vertical = 6.dp), color = Web.muted, style = webText(13))
            options.forEach { (value, text) ->
                WebMenuItem({
                    Text(text, color = if (selected == value) Web.accent else Web.text,
                        fontWeight = if (selected == value) FontWeight.SemiBold else FontWeight.Normal)
                }, { open = false; pick(value) })
            }
        }
    }
}

@Composable
internal fun MeetingFooter(
    m: Meeting, panel: Boolean, replaying: Boolean, replay: MeetingReplay?, position: Long, playing: Boolean, speed: Int,
    members: List<String>, sessions: Map<String, SessionInfo>, shared: Boolean, name: (String) -> String,
    togglePanel: () -> Unit, openReplay: () -> Unit, playPause: () -> Unit, seek: (Long) -> Unit, setSpeed: (Int) -> Unit,
    confirm: (String) -> Unit, showTasks: () -> Unit, stopShare: () -> Unit, share: (String) -> Unit,
    action: (String, JSONObject) -> Unit,
) {
    val ended = m.state == "ended"
    HorizontalDivider(color = Web.border)
    val controls: @Composable () -> Unit = {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            when (m.state) {
                "draft" -> Tool("Start", MeetingIcon.Play, active = true) { action("start", JSONObject()) }
                "running" -> Tool("Pause", MeetingIcon.Pause) { action("pause", JSONObject()) }
                "paused" -> Tool("Resume", MeetingIcon.Play, active = true) { action("resume", JSONObject()) }
                "ended" -> if (!replaying) Tool("Replay", MeetingIcon.Play, click = openReplay)
                else -> Unit
            }
            if (!ended && m.state != "draft") {
                if (m.mode != "standup") ToolMenu("Next speaker", MeetingIcon.Next, "Who speaks next",
                    listOf("" to "In turn") + m.participants.map { it to name(it) }, m.nextPick.orEmpty()) {
                    if (it.isNotEmpty()) action("next", json("agentId" to it))
                }
                ToolMenu("Mode", MeetingIcon.Mode, "Mode, from the next turn", MEETING_MODES, m.mode) { action("mode", json("mode" to it)) }
            }
            val others = members.filter { it !in m.participants }
            if (!ended && others.isNotEmpty()) ToolMenu("Invite", MeetingIcon.Invite, "Invite an agent",
                listOf("" to "Pick an agent") + others.map { it to name(it) }) {
                if (it.isNotEmpty()) action("invite", json("agentId" to it))
            }
            if (!ended) {
                if (shared) Tool("Stop sharing", MeetingIcon.Share, active = true, click = stopShare)
                else ToolMenu("Screen", MeetingIcon.Share, "View to share", listOf("" to "Choose a view", "tasks" to "Tasks") +
                    m.participants.filter { sessions[it]?.id?.isNotEmpty() == true }.map { it to "${name(it)} · Live terminal" }) {
                    when (it) {
                        "" -> Unit
                        "tasks" -> showTasks()
                        else -> share(it)
                    }
                }
            }
            if (replaying && replay != null) {
                MeetingSmall(if (playing) "Pause" else if (position > 0 && position >= replay.duration) "Restart" else "Play",
                    playPause, enabled = replay.entries.isNotEmpty())
                Slider(position.toFloat(), { seek(it.toLong()) },
                    Modifier.width(172.dp).semantics { contentDescription = "Replay position" },
                    enabled = replay.entries.isNotEmpty(), valueRange = 0f..replay.duration.coerceAtLeast(1).toFloat())
                Meta("${replayTime(position)} / ${replayTime(replay.duration)}")
                Choice("", speed.toString(), (1..8).map { "$it" to "$it×" },
                    modifier = Modifier.semantics { contentDescription = "Playback speed" }) { setSpeed(it.toInt()) }
            } else Tool("Chat", MeetingIcon.Chat, panel, click = togglePanel)
        }
    }
    val ending: @Composable () -> Unit = {
        if (!ended) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Tool("Emergency stop", MeetingIcon.Stop, danger = true) { confirm("stop") }
            Tool("End meeting", MeetingIcon.End, active = true, danger = true) { confirm("end") }
        }
    }
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
        if (maxWidth >= 900.dp) {
            Box(Modifier.align(Alignment.Center)) { controls() }
            Box(Modifier.align(Alignment.CenterEnd)) { ending() }
        } else Row(Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            controls()
            ending()
        }
    }
}

private val shortcuts = listOf(
    "Space" to "Pause or resume", "T" to "Toggle transcript",
    "R" to "Toggle recap after the meeting", "L" to "Toggle agents list", "G" to "Switch gallery and focus",
    "J / K" to "Spotlight next or previous agent", "?" to "Show shortcuts",
)

@Composable
internal fun MeetingHelp(close: () -> Unit) {
    AlertDialog(onDismissRequest = close, title = { Text("Meeting shortcuts") }, confirmButton = {
        OutlineButton(close) { Text("Close") }
    }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            shortcuts.forEach { (key, label) ->
                Row {
                    Text(key, Modifier.width(62.dp), style = webText(13, FontWeight.SemiBold))
                    Text(label)
                }
            }
        }
    })
}

@Composable
internal fun MeetingShortcuts(
    nav: Nav, blocked: Boolean, playing: () -> Unit, sound: (() -> Unit)?, transcript: () -> Unit,
    recap: (() -> Unit)?, agents: () -> Unit, focus: () -> Unit, step: (Int) -> Unit, help: () -> Unit, editing: Boolean,
) {
    val handle by rememberUpdatedState<(KeyEvent) -> Boolean> { event ->
        if (blocked || editing || event.repeatCount != 0 || event.isAltPressed || event.isCtrlPressed ||
            event.isMetaPressed || (event.isShiftPressed && event.unicodeChar != '?'.code)) false
        else {
            val action: (() -> Unit)? = when (event.unicodeChar.toChar().lowercaseChar()) {
                ' ' -> playing
                'm' -> sound
                't' -> transcript
                'r' -> recap
                'l' -> agents
                'g' -> focus
                'j' -> ({ step(1) })
                'k' -> ({ step(-1) })
                '?' -> help
                else -> null
            }
            action?.invoke()
            action != null
        }
    }
    DisposableEffect(nav) {
        nav.workspaceKeys = { handle(it) }
        onDispose { nav.workspaceKeys = null }
    }
}

@Composable
internal fun EmojiNotice(emoji: String) {
    Text(emoji, Modifier.semantics { contentDescription = meetingReactions.firstOrNull { it.first == emoji }?.second ?: emoji }
        .background(Web.surface, CircleShape).padding(8.dp), style = webText(28))
}
