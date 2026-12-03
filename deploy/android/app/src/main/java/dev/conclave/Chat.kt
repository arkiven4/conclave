package dev.conclave

import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.coerceIn
import androidx.compose.ui.unit.dp
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.launch
import org.json.JSONObject

fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

private val clock = SimpleDateFormat("EEE HH:mm", Locale.getDefault())

@Composable
fun WorkspaceScreen(api: Api, live: Live, screen: Screen.Space, nav: Nav, desktop: Boolean, settings: Boolean = false) {
    val ws = screen.ws
    val channel = screen.channel
    val scope = rememberCoroutineScope()
    val base = "api/workspaces/${enc(ws.id)}"
    var channels by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var meetings by remember { mutableStateOf<List<Meeting>>(emptyList()) }
    var thread by remember(channel, settings) { mutableStateOf<Message?>(null) }
    var drawer by remember(settings) { mutableStateOf(false) }
    var sidebarWidth by remember { mutableStateOf(api.deviceInt("sidebarWidth").dp) }
    var threadWidth by remember { mutableStateOf(api.deviceInt("threadWidth").dp) }
    var error by remember { mutableStateOf<String?>(null) }
    val unread = remember { mutableStateMapOf<String, Int>() }
    val messages = remember(channel) { mutableStateListOf<Message>() }
    val replies = remember(thread?.id) { mutableStateListOf<Message>() }
    var more by remember(channel) { mutableStateOf(false) }

    LaunchedEffect(ws.id) {
        runCatching {
            channels = Parse.channels(api.get("$base/channels"))
            meetings = Parse.meetings(api.get("$base/meetings"))
        }.onFailure { if (it is Unauthorized) nav.signedOut() else error = it.message }
    }
    LaunchedEffect(ws.id, channel, settings) {
        if (settings) return@LaunchedEffect
        unread.remove(channel)
        runCatching { api.get("$base/channels/${enc(channel)}/messages?limit=50") }
            .onSuccess {
                messages.addAll(0, Parse.messages(it).filter { m -> messages.none { row -> row.id == m.id } })
                more = JSONObject(it).optBoolean("more")
            }
            .onFailure { if (it is Unauthorized) nav.signedOut() else if (it !is kotlinx.coroutines.CancellationException) error = it.message }
    }
    LaunchedEffect(thread?.id) {
        val root = thread ?: return@LaunchedEffect
        replies.clear()
        runCatching { api.get("$base/channels/${enc(root.channel)}/messages?thread=${enc(root.id)}") }
            .onSuccess { r ->
                replies.addAll(0, Parse.messages(r).filter { m -> m.id != root.id && replies.none { it.id == m.id } })
            }
            .onFailure { if (it is Unauthorized) nav.signedOut() }
    }
    LaunchedEffect(ws.id, channel, thread?.id, settings) {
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
                        m.channel == channel && !settings -> if (messages.none { it.id == m.id }) messages.add(m)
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
        val body = JSONObject().put("text", text)
        if (inThread != null) body.put("thread", inThread)
        val m = Parse.message(JSONObject(api.post("$base/channels/${enc(channel)}/messages", body)))
        if (inThread == null) { if (messages.none { it.id == m.id }) messages.add(m) }
        else if (replies.none { it.id == m.id }) replies.add(m)
    }

    suspend fun older() {
        val first = messages.firstOrNull() ?: return
        val r = api.get("$base/channels/${enc(channel)}/messages?limit=50&before=${first.ts}")
        messages.addAll(0, Parse.messages(r).filter { o -> messages.none { it.id == o.id } })
        more = JSONObject(r).optBoolean("more")
    }

    fun openChannel(id: String) {
        drawer = false
        if (settings && id == channel) nav.pop() else nav.push(Screen.Space(ws, id))
    }

    val handleKey by rememberUpdatedState<(KeyEvent) -> Boolean> { event ->
        val key = event.keyCode
        when {
            key == KeyEvent.KEYCODE_ESCAPE && drawer -> { drawer = false; true }
            key == KeyEvent.KEYCODE_ESCAPE && thread != null -> { thread = null; true }
            event.isCtrlPressed && key == KeyEvent.KEYCODE_K -> { nav.push(Screen.Jump); true }
            event.isCtrlPressed && event.isShiftPressed && key == KeyEvent.KEYCODE_F -> { nav.push(Screen.Search); true }
            event.isAltPressed && !event.isCtrlPressed &&
                (key == KeyEvent.KEYCODE_DPAD_UP || key == KeyEvent.KEYCODE_DPAD_DOWN) -> {
                val ids = channels.map { it.id }
                val current = ids.indexOf(channel)
                val direction = if (key == KeyEvent.KEYCODE_DPAD_UP) -1 else 1
                for (step in 1 until (if (current < 0) ids.size + 1 else ids.size)) {
                    val id = ids[Math.floorMod(current + direction * step, ids.size)]
                    if (!event.isShiftPressed || (unread[id] ?: 0) > 0) {
                        openChannel(id)
                        break
                    }
                }
                true
            }
            else -> false
        }
    }
    DisposableEffect(nav, settings) {
        nav.workspaceKeys = { handleKey(it) }
        onDispose { nav.workspaceKeys = null }
    }
    BackHandler(drawer || thread != null) { if (drawer) drawer = false else thread = null }

    val sidebar: @Composable (Modifier) -> Unit = { mod ->
        Sidebar(ws, channels, meetings, channel, unread, error, mod,
            onChannel = ::openChannel,
            onMeeting = { drawer = false; nav.push(Screen.MeetingRoom(ws, it.id)) },
            onNewMeeting = { drawer = false; nav.push(Screen.NewMeeting(ws, channel)) },
            onSettings = { drawer = false; nav.push(Screen.WorkspaceSettings(ws, channel)) })
    }
    val chat: @Composable (Modifier, Boolean) -> Unit = { mod, compact ->
        val ch = channels.firstOrNull { it.id == channel }
        Column(mod) {
            Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).padding(start = 20.dp, end = 16.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (compact) TextButton(onClick = { drawer = true }) { Text("Channels") }
                Column(Modifier.weight(1f)) {
                    Text(ch?.label ?: "#$channel", style = MaterialTheme.typography.titleMedium)
                    ch?.topic?.takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Web.muted) }
                }
            }
            HorizontalDivider(color = Web.border)
            key(channel) {
                MessageList(messages, Modifier.weight(1f), more = more, onOlder = { scope.launch { runCatching { older() } } },
                    onThread = { thread = it })
                Composer(if (ch?.agentId != null) "Message ${ch.label}" else "Message ${ch?.label ?: "#$channel"}") {
                    send(it, null)
                }
            }
        }
    }
    val threadPane: @Composable (Modifier, Message) -> Unit = { mod, root ->
        Column(mod) {
            Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).padding(start = 20.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text("Thread", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                ShellIcon("Close", CLOSE_ICON) { thread = null }
            }
            HorizontalDivider(color = Web.border)
            key(root.id) {
                MessageList(listOf(root) + replies, Modifier.weight(1f), more = false, onOlder = {}, onThread = null)
                Composer("Reply in thread") { send(it, root.id) }
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
        val sidebarMax = maxWidth * .4f
        val side = (sidebarWidth.takeIf { it > 0.dp } ?: 240.dp).coerceIn(180.dp, sidebarMax.coerceAtLeast(180.dp))
        val panelMax = minOf(maxWidth * .55f, maxWidth - side - 246.dp)
        val hasSidePanel = desktop && panelMax >= 280.dp
        val panel = (threadWidth.takeIf { it > 0.dp } ?: (maxWidth * .29f).coerceIn(320.dp, 640.dp))
            .coerceIn(280.dp, panelMax.coerceAtLeast(280.dp))
        val root = thread
        Row(Modifier.fillMaxSize()) {
            if (desktop) {
                sidebar(Modifier.width(side).fillMaxHeight())
                ResizeHandle("Resize the sidebar", side, 180.dp, sidebarMax, fromRight = false, deviceKey = "sidebarWidth", api = api) {
                    sidebarWidth = it
                }
            }
            val main = Modifier.weight(1f).fillMaxHeight()
            when {
                settings -> Column(main) {
                    if (!desktop) TextButton({ drawer = true }) { Text("Channels") }
                    Coming("Workspace settings", "A3")
                }
                root != null && !hasSidePanel -> threadPane(main, root)
                else -> chat(main, !desktop)
            }
            if (root != null && hasSidePanel) {
                ResizeHandle("Resize the side panel", panel, 280.dp, panelMax, fromRight = true, deviceKey = "threadWidth", api = api) {
                    threadWidth = it
                }
                threadPane(Modifier.width(panel).fillMaxHeight(), root)
            }
        }
        if (!desktop && drawer) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = .32f)).semantics {
                contentDescription = "Close Channels"
            }.clickable { drawer = false })
            sidebar(Modifier.width(240.dp).fillMaxHeight())
        }
    }
}

@Composable
private fun ResizeHandle(
    label: String, width: Dp, min: Dp, max: Dp, fromRight: Boolean, deviceKey: String, api: Api, change: (Dp) -> Unit,
) {
    val current by rememberUpdatedState(width)
    val clamp = max.coerceAtLeast(min)
    var focused by remember { mutableStateOf(false) }

    fun resize(step: Int) {
        val next = (current + step.dp).coerceIn(min, clamp)
        change(next)
        api.saveDeviceInt(deviceKey, next.value.toInt())
    }

    fun save(value: Dp) { api.saveDeviceInt(deviceKey, value.value.toInt()) }
    Box(
        Modifier.width(12.dp).fillMaxHeight().semantics {
            contentDescription = label
            customActions = listOf(-16 to "Decrease width", 16 to "Increase width").map { (step, title) ->
                CustomAccessibilityAction(title) {
                    resize(step)
                    true
                }
            }
        }.onFocusChanged { focused = it.isFocused }.onKeyEvent { event ->
            if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
            val step = when (event.key) {
                Key.DirectionLeft -> -16
                Key.DirectionRight -> 16
                else -> return@onKeyEvent false
            }
            resize(if (fromRight) -step else step)
            true
        }.focusable().pointerInput(min, clamp, fromRight) {
            var dragWidth = 0.dp
            detectHorizontalDragGestures(
                onDragStart = { dragWidth = current },
                onDragEnd = { save(dragWidth) },
                onDragCancel = { save(dragWidth) },
            ) { event, delta ->
                event.consume()
                dragWidth = (dragWidth + (if (fromRight) -delta else delta).toDp()).coerceIn(min, clamp)
                change(dragWidth)
            }
        },
        contentAlignment = Alignment.Center,
    ) { VerticalDivider(color = if (focused) Web.accent else Web.border) }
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
    onChannel: (String) -> Unit, onMeeting: (Meeting) -> Unit, onNewMeeting: () -> Unit, onSettings: () -> Unit,
) {
    Column(mod.background(Web.side)) {
        Row(Modifier.fillMaxWidth().height(52.dp).padding(start = 16.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable(onClick = onSettings)) {
                Text(ws.name.ifEmpty { ws.id }, color = Color.White, style = MaterialTheme.typography.titleMedium,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                val host = if (ws.host == "local") "This computer" else ws.host
                Text(host + (ws.lead?.let { " · Lead: $it" } ?: ""), color = Web.sideText,
                    style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            ShellIcon("Workspace settings", Destination.Settings.icon, Web.sideText, onSettings)
        }
        HorizontalDivider(color = Color.White.copy(alpha = .12f))
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(12.dp)) }
        LazyColumn(Modifier.weight(1f)) {
            item { Section("Channels") }
            items(channels.filter { it.agentId == null }, key = { it.id }) { SideRow(it.label, it.id == current, unread[it.id]) { onChannel(it.id) } }
            item { Section("Direct messages") }
            items(channels.filter { it.agentId != null }, key = { it.id }) { SideRow(it.label, it.id == current, unread[it.id]) { onChannel(it.id) } }
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { Section("Meetings") }
                    TextButton(onClick = onNewMeeting) { Text("Start a meeting", color = Web.sideText) }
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
    Text(title.uppercase(), color = Web.sideText, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(16.dp, 14.dp, 16.dp, 4.dp))

@Composable
private fun SideRow(label: String, selected: Boolean, badge: Int?, sub: String? = null, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp).clip(Web.row)
            .background(if (selected) Color.White.copy(alpha = .14f) else Color.Transparent)
            .clickable(onClick = onClick).heightIn(min = 32.dp).padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis,
                color = if (selected || (badge ?: 0) > 0) Color.White else Web.sideText,
                fontWeight = if (selected || (badge ?: 0) > 0) FontWeight.Bold else null)
            if (sub != null) Text(sub, style = MaterialTheme.typography.labelMedium, color = Web.sideText)
        }
        if ((badge ?: 0) > 0) Text("$badge", style = MaterialTheme.typography.labelMedium, color = Color.White)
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
    Row(Modifier.fillMaxWidth().padding(start = 12.dp, top = 6.dp, end = 20.dp, bottom = 6.dp)) {
        Initial(m.authorName, authorColor(m.authorKind, m.authorName))
        Spacer(Modifier.width(16.dp))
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

    fun submit() {
        if (busy || text.isBlank()) return
        val draft = text
        busy = true
        error = null
        scope.launch {
            runCatching { onSend(draft.trim()) }.onSuccess {
                if (text == draft) text = ""
            }.onFailure { error = it.message }
            busy = false
        }
    }
    Column(Modifier.fillMaxWidth().padding(8.dp)) {
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(text, { text = it }, placeholder = { Text(hint) }, maxLines = 6,
                modifier = Modifier.weight(1f).onPreviewKeyEvent { event ->
                    if (event.key != Key.Enter || event.isShiftPressed) return@onPreviewKeyEvent false
                    if (event.type == KeyEventType.KeyDown) submit()
                    true
                })
            Button(enabled = !busy && text.isNotBlank(), onClick = ::submit) { Text("Send") }
        }
    }
}
