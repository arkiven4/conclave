package dev.agentmeet

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

private val clock = SimpleDateFormat("EEE HH:mm", Locale.getDefault())

/** Wide (tablet landscape, >= 840 dp): channels | messages | thread side by side. Otherwise one pane at a time. */
@Composable
fun WorkspaceScreen(api: Api, live: Live, ws: Workspace, nav: Nav) {
    val scope = rememberCoroutineScope()
    val base = "api/workspaces/${enc(ws.id)}"
    var channels by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var meetings by remember { mutableStateOf<List<Meeting>>(emptyList()) }
    var channel by remember { mutableStateOf<String?>(null) }
    var thread by remember { mutableStateOf<Message?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val unread = remember { mutableStateMapOf<String, Int>() }
    val messages = remember { mutableStateListOf<Message>() }
    val replies = remember { mutableStateListOf<Message>() }
    var more by remember { mutableStateOf(false) }

    LaunchedEffect(ws.id) {
        runCatching {
            channels = Parse.channels(api.get("$base/channels"))
            meetings = Parse.meetings(api.get("$base/meetings"))
        }.onFailure { if (it is Unauthorized) nav.signedOut() else error = it.message }
    }
    LaunchedEffect(ws.id, channel) {
        val ch = channel ?: return@LaunchedEffect
        thread = null
        unread.remove(ch)
        messages.clear()
        runCatching { api.get("$base/channels/${enc(ch)}/messages?limit=50") }
            .onSuccess { messages.addAll(Parse.messages(it)); more = JSONObject(it).optBoolean("more") }
            .onFailure { error = it.message }
    }
    LaunchedEffect(thread?.id) {
        val root = thread ?: return@LaunchedEffect
        replies.clear()
        runCatching { api.get("$base/channels/${enc(root.channel)}/messages?thread=${enc(root.id)}") }
            .onSuccess { r -> replies.addAll(Parse.messages(r).filter { it.id != root.id }) }
    }
    LaunchedEffect(ws.id) {
        live.events.collect { (name, o) ->
            when (name) {
                "chat:message" -> {
                    if (o.optString("workspace") != ws.id) return@collect
                    val m = Parse.message(o.getJSONObject("message"))
                    if (channels.none { it.id == m.channel }) runCatching { channels = Parse.channels(api.get("$base/channels")) }
                    when {
                        m.thread != null -> {
                            val i = messages.indexOfFirst { it.id == m.thread }
                            if (i >= 0) messages[i] = messages[i].copy(replies = messages[i].replies + 1)
                            if (thread?.id == m.thread && replies.none { it.id == m.id }) replies.add(m)
                        }
                        m.channel == channel -> if (messages.none { it.id == m.id }) messages.add(m)
                        else -> unread[m.channel] = (unread[m.channel] ?: 0) + 1
                    }
                }
                "agent:meeting" -> {
                    val mt = Parse.meeting(o.getJSONObject("meeting"))
                    if (mt.workspace == ws.id) meetings = listOf(mt) + meetings.filter { it.id != mt.id }
                }
            }
        }
    }

    suspend fun send(text: String, inThread: String?) {
        val ch = channel ?: return
        val body = JSONObject().put("text", text)
        if (inThread != null) body.put("thread", inThread)
        val m = Parse.message(JSONObject(api.post("$base/channels/${enc(ch)}/messages", body)))
        if (inThread == null) { if (messages.none { it.id == m.id }) messages.add(m) }
        else if (replies.none { it.id == m.id }) replies.add(m)
    }

    suspend fun older() {
        val first = messages.firstOrNull() ?: return
        val r = api.get("$base/channels/${enc(channel!!)}/messages?limit=50&before=${first.ts}")
        messages.addAll(0, Parse.messages(r).filter { o -> messages.none { it.id == o.id } })
        more = JSONObject(r).optBoolean("more")
    }

    val sidebar: @Composable (Modifier) -> Unit = { mod ->
        Sidebar(ws, channels, meetings, channel, unread, error, mod,
            onChannel = { channel = it },
            onMeeting = { nav.push(Screen.MeetingRoom(ws, it.id)) },
            onNewMeeting = { nav.push(Screen.NewMeeting(ws, channel ?: "general")) },
            onBack = { nav.pop() })
    }
    val chat: @Composable (Modifier, Boolean) -> Unit = { mod, showBack ->
        val ch = channels.firstOrNull { it.id == channel }
        Column(mod) {
            Bar(ch?.label ?: channel.orEmpty(), sub = ch?.topic?.ifEmpty { null } ?: if (ch?.agentId != null) "Direct message" else null,
                onBack = if (showBack) ({ channel = null }) else null)
            MessageList(messages, Modifier.weight(1f), more = more, onOlder = { scope.launch { runCatching { older() } } },
                onThread = { thread = it })
            Composer(if (ch?.agentId != null) "Message ${ch.label}" else "Message ${ch?.label.orEmpty()} (@mention an agent)") {
                send(it, null)
            }
        }
    }
    val threadPane: @Composable (Modifier, Message) -> Unit = { mod, root ->
        Column(mod) {
            Bar("Thread", sub = null, onBack = { thread = null })
            MessageList(listOf(root) + replies, Modifier.weight(1f), more = false, onOlder = {}, onThread = null)
            Composer("Reply in thread") { send(it, root.id) }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
        val wide = maxWidth >= 840.dp
        val medium = maxWidth >= 600.dp
        if (wide || medium) {
            BackHandler(thread != null) { thread = null }
            Row(Modifier.fillMaxSize()) {
                sidebar(Modifier.width(260.dp).fillMaxHeight())
                VerticalDivider()
                val t = thread
                when {
                    channel == null -> Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.Center) {
                        Text("Pick a channel or an agent")
                    }
                    t != null && !wide -> threadPane(Modifier.weight(1f).fillMaxHeight(), t)
                    else -> chat(Modifier.weight(1f).fillMaxHeight(), false)
                }
                if (wide && t != null) {
                    VerticalDivider()
                    threadPane(Modifier.width(360.dp).fillMaxHeight(), t)
                }
            }
        } else {
            val t = thread
            BackHandler(channel != null) { if (thread != null) thread = null else channel = null }
            when {
                channel == null -> sidebar(Modifier.fillMaxSize())
                t != null -> threadPane(Modifier.fillMaxSize(), t)
                else -> chat(Modifier.fillMaxSize(), true)
            }
        }
    }
}

@Composable
fun Bar(title: String, sub: String?, onBack: (() -> Unit)?, actions: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(4.dp, 4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) TextButton(onClick = onBack) { Text("‹ Back") } else Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        actions()
    }
    HorizontalDivider()
}

@Composable
private fun Sidebar(
    ws: Workspace, channels: List<Channel>, meetings: List<Meeting>, current: String?, unread: Map<String, Int>,
    error: String?, mod: Modifier,
    onChannel: (String) -> Unit, onMeeting: (Meeting) -> Unit, onNewMeeting: () -> Unit, onBack: () -> Unit,
) {
    Column(mod) {
        Bar(ws.name.ifEmpty { ws.id }, sub = if (ws.freeMode) "Free mode on" else null, onBack = onBack)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(12.dp)) }
        LazyColumn(Modifier.weight(1f)) {
            item { Section("Channels") }
            items(channels.filter { it.agentId == null }, key = { it.id }) { SideRow(it.label, it.id == current, unread[it.id]) { onChannel(it.id) } }
            item { Section("Direct messages") }
            items(channels.filter { it.agentId != null }, key = { it.id }) { SideRow(it.label, it.id == current, unread[it.id]) { onChannel(it.id) } }
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { Section("Meetings") }
                    TextButton(onClick = onNewMeeting) { Text("+ Start") }
                }
            }
            items(meetings.take(20), key = { it.id }) { m ->
                SideRow(m.topic, false, null, sub = "${modeLabel(m.mode)} · ${m.state}") { onMeeting(m) }
            }
        }
    }
}

fun modeLabel(mode: String) = MEETING_MODES.firstOrNull { it.first == mode }?.second ?: mode

@Composable
private fun Section(title: String) =
    Text(title.uppercase(), style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(16.dp, 14.dp, 16.dp, 4.dp))

@Composable
private fun SideRow(label: String, selected: Boolean, badge: Int?, sub: String? = null, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .background(if (selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent)
            .clickable(onClick = onClick).padding(16.dp, 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if ((badge ?: 0) > 0) FontWeight.Bold else null)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall)
        }
        if ((badge ?: 0) > 0) Text("$badge", style = MaterialTheme.typography.labelMedium)
    }
}

@Composable
private fun MessageList(list: List<Message>, mod: Modifier, more: Boolean, onOlder: () -> Unit, onThread: ((Message) -> Unit)?) {
    val state = rememberLazyListState()
    // Follow new messages, like a chat app.
    LaunchedEffect(list.size) { if (list.isNotEmpty()) state.scrollToItem(list.size - 1 + if (more) 1 else 0) }
    LazyColumn(mod, state = state) {
        if (more) item { TextButton(onClick = onOlder, modifier = Modifier.fillMaxWidth()) { Text("Load older") } }
        items(list, key = { it.id }) { m -> MessageRow(m, onThread) }
    }
}

@Composable
fun Initial(name: String, color: Color) {
    Box(Modifier.size(32.dp).background(color, CircleShape), contentAlignment = Alignment.Center) {
        Text(name.take(1).uppercase(), color = Color.Black, fontWeight = FontWeight.Bold)
    }
}

fun authorColor(kind: String, name: String): Color = when (kind) {
    "human" -> Color(0xFF8AB4F8)
    "system" -> Color(0xFF9E9E9E)
    else -> listOf(0xFFF6AE2D, 0xFF81C995, 0xFFF28B82, 0xFFC58AF9, 0xFF78D9EC, 0xFFFDD663)
        .let { Color(it[Math.floorMod(name.hashCode(), it.size)]) }
}

@Composable
private fun MessageRow(m: Message, onThread: ((Message) -> Unit)?) {
    Row(Modifier.fillMaxWidth().padding(12.dp, 8.dp)) {
        Initial(m.authorName, authorColor(m.authorKind, m.authorName))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(m.authorName, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(8.dp))
                Text(clock.format(Date(m.ts)), style = MaterialTheme.typography.bodySmall)
            }
            SelectionContainer { Text(m.text) }
            m.files.forEach { Text("📎 $it", style = MaterialTheme.typography.bodySmall) }
            if (onThread != null) {
                TextButton(onClick = { onThread(m) }, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                    Text(if (m.replies > 0) "${m.replies} ${if (m.replies == 1) "reply" else "replies"}" else "Reply",
                        style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}

/** Text box + Send. The text stays when sending fails, so nothing typed is lost. */
@Composable
fun Composer(hint: String, onSend: suspend (String) -> Unit) {
    var text by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().padding(8.dp)) {
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(text, { text = it }, placeholder = { Text(hint) }, maxLines = 6, modifier = Modifier.weight(1f))
            Button(enabled = !busy && text.isNotBlank(), onClick = {
                busy = true
                error = null
                scope.launch {
                    runCatching { onSend(text.trim()) }.onSuccess { text = "" }.onFailure { error = it.message }
                    busy = false
                }
            }) { Text("Send") }
        }
    }
}
