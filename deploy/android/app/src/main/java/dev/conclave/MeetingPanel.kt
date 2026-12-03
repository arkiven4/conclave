package dev.conclave

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp

@Composable
internal fun MeetingPanel(
    m: Meeting, tab: String, changeTab: (String) -> Unit, replaying: Boolean, replay: MeetingReplay?, name: (String) -> String,
    detail: String?, activity: MeetingActivityFeed, states: Map<String, TileStatus>, recipient: String, setRecipient: (String) -> Unit,
    seek: (Long) -> Unit, notice: (String) -> Unit, modifier: Modifier, focusMessage: Int, editing: (Boolean) -> Unit,
    draft: String, updateDraft: (String) -> Unit, sending: Boolean, send: (String, String) -> Unit,
) {
    val ended = m.state == "ended"
    var query by remember { mutableStateOf("") }
    val messageFocus = remember { FocusRequester() }
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    fun copy(label: String, text: String) {
        clipboard?.setPrimaryClip(ClipData.newPlainText(label, text))
        notice(if (clipboard == null) "Could not copy ${label.lowercase()}." else "$label copied.")
    }
    val visibleTurns = m.turns.filter { it.skipped == null && !it.pass }
    fun copyTranscript() = copy("Transcript", visibleTurns.joinToString("\n\n") { "${name(it.by)} (round ${it.round}): ${it.text}" })
    val tabs = if (replaying) listOf("Transcript", "Recap") else buildList {
        add("Chat")
        add("Transcript")
        add("Decisions")
        if (tab == "Tree") add("Tree") else if (detail != null) add("Activity")
        if (ended) add("Recap")
    }
    DisposableEffect(Unit) { onDispose { editing(false) } }
    LaunchedEffect(tab, focusMessage) {
        if (tab == "Chat" && !ended && focusMessage > 0) messageFocus.requestFocus()
    }
    Column(modifier.fillMaxHeight().background(Web.surface)) {
        val labels = tabs.associateWith { value ->
            if (value == "Decisions" && m.decisions.isNotEmpty()) "Decisions (${m.decisions.size})" else value
        }
        WorkTabs(labels.values.toList(), labels[tab].orEmpty(), webText(13, FontWeight.SemiBold)) { selected ->
            labels.entries.firstOrNull { it.value == selected }?.let { changeTab(it.key) }
        }
        when (tab) {
            "Chat" -> {
                val list = rememberLazyListState()
                LaunchedEffect(m.turns.size) { if (m.turns.isNotEmpty()) list.scrollToItem(m.turns.lastIndex) }
                LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(16.dp, 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (m.turns.isEmpty()) item { Meta(meetingEmptyText(m)) }
                    items(m.turns) { turn -> TurnText(turn, name(turn.by)) }
                }
                if (!ended) {
                    if (m.notes.isNotEmpty()) Text("Private note waiting for ${m.notes.joinToString(transform = name)} (sent with their next turn).",
                        Modifier.padding(horizontal = 16.dp), color = Web.muted, style = webText(13))
                    val to = recipient.takeIf { it in m.participants }.orEmpty()
                    fun submit() {
                        if (draft.isBlank() || sending) return
                        send(draft.trim(), to)
                    }
                    HorizontalDivider(color = Web.border)
                    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Choice("", to, listOf("" to "Everyone") + m.participants.map { it to "Only ${name(it)} (private)" },
                            modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Send to" }, pick = setRecipient)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
                            WebField(draft, { updateDraft(it.take(4000)) },
                                Modifier.weight(1f).focusRequester(messageFocus).onFocusChanged { editing(it.isFocused) }
                                    .semantics { contentDescription = "Message" }
                                    .onPreviewKeyEvent {
                                        if (it.key == Key.Enter && !it.isShiftPressed) {
                                            if (it.type == KeyEventType.KeyDown) submit()
                                            true
                                        } else false
                                    },
                                enabled = !sending, placeholder = {
                                    Text(if (to.isEmpty()) "Say something to everyone" else "Private note for ${name(to)}'s next turn")
                                },
                                minLines = 2, maxLines = 4, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                                keyboardActions = KeyboardActions(onSend = { submit() }))
                            PrimaryButton(::submit, enabled = draft.isNotBlank() && !sending) { Text("Send") }
                        }
                    }
                }
            }
            "Transcript" -> {
                if (replaying && replay != null) {
                    val matches = remember(replay, query, name) {
                        replay.entries.filter { (turn) -> "${name(turn.by)} ${turn.displayText()}".contains(query.trim(), ignoreCase = true) }
                    }
                    LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(14.dp, 10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        item {
                            Text("Turn timeline", style = webText(15, FontWeight.Bold))
                            ReplayLanes(replay, name)
                            Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                WebField(query, { query = it }, Modifier.weight(1f).onFocusChanged { editing(it.isFocused) },
                                    placeholder = { Text("Search transcript") }, singleLine = true)
                                MeetingSmall("Copy transcript", ::copyTranscript)
                            }
                            if (matches.isEmpty()) Meta(if (query.isBlank()) "No recorded turns." else "No matching turns.")
                        }
                        items(matches) { (turn, at) ->
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                MeetingSmall("${replayTime(at)} · ${name(turn.by)}", { seek(at) },
                                    description = "Jump to ${name(turn.by)} at ${replayTime(at)}")
                                SelectionContainer { Text(turn.displayText()) }
                            }
                        }
                    }
                } else LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(14.dp, 10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    item { MeetingSmall("Copy transcript", ::copyTranscript) }
                    items(visibleTurns) { turn -> TurnText(turn, name(turn.by)) }
                }
            }
            else -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (tab) {
                    "Decisions" -> if (m.summary.isBlank() && m.decisions.isEmpty())
                        Meta("The moderator writes the summary and decisions when the meeting ends.") else MeetingNotes(m)
                    "Recap" -> if (replay != null) {
                        val facts = replay.facts(m, name)
                        MeetingSmall("Copy as Markdown", { copy("Recap", recapMarkdown(m, facts)) })
                        facts.forEach { Text("• $it") }
                        Meta(REPLAY_SOURCE)
                        MeetingNotes(m)
                    }
                    "Activity" -> detail?.let { MeetingActivityDetails(activity, m, it, states[it], name) }
                    "Tree" -> MeetingTree(activity.tasks, name)
                }
            }
        }
    }
}

@Composable
private fun ReplayLanes(replay: MeetingReplay, name: (String) -> String) {
    Column(Modifier.padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        replay.lanes.forEach { (id, entries) ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("${name(id)} · ${entries.size}", Modifier.width(104.dp), style = webText(12), maxLines = 1)
                Canvas(Modifier.weight(1f).height(12.dp).background(Web.surface2, Web.row)) {
                    entries.forEach { entry ->
                        drawCircle(if (entry.turn.skipped == null) Web.accent else Web.error, radius = 2.dp.toPx(),
                            center = Offset(size.width * (entry.seek.toFloat() / replay.duration.coerceAtLeast(1)), size.height / 2))
                    }
                }
            }
        }
    }
}

@Composable
private fun TurnText(turn: Turn, name: String) {
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(name, color = if (turn.by == "human") Web.accent else Web.text, style = webText(13, FontWeight.Bold))
            Meta(if (turn.round > 0) " · round ${turn.round}" else " · before start")
        }
        SelectionContainer { Text(turn.displayText()) }
    }
}

@Composable
internal fun MeetingEnded(m: Meeting, modifier: Modifier) {
    Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).background(Web.surface, Web.panel).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("The meeting has ended.", style = webText(17, FontWeight.Bold))
        if (m.summary.isNotEmpty()) SelectionContainer { Text(m.summary) }
        m.decisions.forEach { SelectionContainer { Text("• $it") } }
    }
}

@Composable
private fun MeetingNotes(m: Meeting) {
    if (m.summary.isNotBlank()) {
        Text("Summary", style = webText(15, FontWeight.Bold))
        SelectionContainer { Text(m.summary) }
    }
    if (m.decisions.isNotEmpty()) {
        Text("Decisions", style = webText(15, FontWeight.Bold))
        m.decisions.forEach { SelectionContainer { Text("• $it") } }
    }
}

private fun recapMarkdown(m: Meeting, facts: List<String>): String {
    fun escape(text: String) = buildString {
        text.forEach { ch ->
            if (ch in "\\`*_{}[]()#+.!|<>~&-") append('\\')
            append(ch)
        }
    }
    fun line(text: String) = escape(text.trim().replace(Regex("\\s+"), " "))
    return buildList {
        add("# ${line(m.topic)}")
        add(facts.joinToString("\n") { "- ${line(it)}" })
        add(REPLAY_SOURCE)
        if (m.summary.isNotBlank()) add("## Summary\n\n" + escape(m.summary))
        if (m.decisions.isNotEmpty()) add("## Decisions\n\n" + m.decisions.joinToString("\n") { "- ${line(it)}" })
    }.joinToString("\n\n")
}
