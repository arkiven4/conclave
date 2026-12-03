package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal fun channelLink(api: Api, ws: String, channel: String) =
    api.baseUrl + "/w/" + enc(ws) + "/c/" + enc(channel)

private fun time(ts: Long) = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(ts))
private fun day(ts: Long) = DateFormat.getDateInstance(DateFormat.FULL).format(Date(ts))

@Composable
internal fun ActionDialog(title: String, action: String, nav: Nav, close: () -> Unit, enabled: Boolean = true,
                          perform: suspend () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val dismiss = { if (!busy) close() }
    AlertDialog(onDismissRequest = dismiss, title = { Text(title) }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            content()
            error?.let { ErrorBanner(it) }
        }
    }, confirmButton = {
        Button({
            busy = true
            error = null
            scope.launch {
                val result = apiAttempt(nav, { error = it }) { perform(); true }
                busy = false
                if (result == true) close()
            }
        }, enabled = enabled && !busy) { Text(action) }
    }, dismissButton = { TextButton(dismiss, enabled = !busy) { Text("Cancel") } })
}

internal enum class MessageAction { React, Follow, Unread, Remind, Forward, CopyText, CopyLink, Pin, Save, Edit, Delete, History, Profile, Ack }

@Composable
internal fun ChatTimeline(api: Api, workspace: String, agents: List<Agent>, messages: List<Message>, modifier: Modifier, more: Boolean = false, readAfter: Long = 0L,
                          user: String, admin: Boolean, saved: Set<String>, follows: JSONObject?,
                          onOlder: () -> Unit = {}, onThread: ((Message) -> Unit)? = null,
                          jumpTo: String? = null, onJumped: () -> Unit = {}, onAtLatest: (Boolean) -> Unit = {},
                          intro: (@Composable () -> Unit)? = null, onFile: (Message, Attachment) -> Unit,
                          collapseImages: Boolean = false, threadBadges: Map<String, ThreadEntry> = emptyMap(),
                          action: (Message, MessageAction, String?) -> Unit) {
    val inThread = onThread == null
    val rows = messages.filterIndexed { index, m -> !m.deleted || m.replies > 0 || (inThread && index == 0) }
    val days = remember(rows) { rows.map { day(it.ts) } }
    val newId = if (readAfter > 0L) rows.firstOrNull { it.ts > readAfter && !(it.authorKind == "human" && it.authorId == user) }?.id else null
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var following by remember { mutableStateOf(true) }
    var flash by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(flash) {
        if (flash != null) { delay(1500); flash = null }
    }
    val latestChanged by rememberUpdatedState(onAtLatest)
    val loadOlder by rememberUpdatedState(onOlder)
    val jumped by rememberUpdatedState(onJumped)
    LaunchedEffect(state) {
        var wasScrolling = false
        snapshotFlow { state.isScrollInProgress to (state.firstVisibleItemIndex == 0) }.collect { (scrolling, bottom) ->
            if (scrolling || wasScrolling) {
                following = bottom
                latestChanged(bottom)
            }
            wasScrolling = scrolling
        }
    }
    LaunchedEffect(rows.lastOrNull()?.id) { if (following && rows.isNotEmpty()) state.scrollToItem(0) }
    LaunchedEffect(jumpTo, rows.size, more) {
        if (jumpTo == null) return@LaunchedEffect
        val index = rows.indexOfLast { it.id == jumpTo }
        if (index >= 0) {
            following = index == rows.lastIndex
            state.scrollToItem(rows.lastIndex - index)
            flash = jumpTo
            latestChanged(following)
            jumped()
        } else if (more && rows.size < 500) loadOlder()
        else jumped()
    }
    LaunchedEffect(state, more, rows.firstOrNull()?.id) {
        if (!more || rows.isEmpty()) return@LaunchedEffect
        snapshotFlow { state.layoutInfo.visibleItemsInfo.any { it.index >= rows.lastIndex } }.collect { nearTop ->
            if (nearTop && state.firstVisibleItemIndex > 0) loadOlder()
        }
    }
    Box(modifier) {
        if (rows.isEmpty() && intro != null) intro()
        else LazyColumn(Modifier.fillMaxSize(), state = state, reverseLayout = true,
            contentPadding = PaddingValues(vertical = 6.dp)) {
            itemsIndexed(rows.asReversed(), key = { _, m -> m.id }) { reversed, m ->
                val index = rows.lastIndex - reversed
                val prev = rows.getOrNull(index - 1)
                val sameDay = index > 0 && days[index - 1] == days[index]
                val isNew = m.id == newId
                val grouped = !isNew && prev != null && sameDay && !prev.deleted && !m.deleted && m.authorKind != "system" &&
                    prev.authorKind == m.authorKind && prev.authorId == m.authorId && m.ts - prev.ts in 0L until 300_000L
                val defaultFollow = (m.authorKind == "human" && m.authorId == user) || user in m.replyAuthors
                val followed = follows?.optBoolean(m.id, defaultFollow) ?: defaultFollow
                Column {
                    if (!sameDay && !inThread) TimelineDivider(days[index], Web.muted)
                    if (isNew) TimelineDivider("New", Web.errorInk)
                    if (inThread && index == 1) TimelineDivider((rows.size - 1).toString() + if (rows.size == 2) " reply" else " replies", Web.muted)
                    ChatMessageRow(api, workspace, agents, m, grouped, user, admin, m.id in saved, followed, onThread, onFile,
                        collapseImages, threadBadges[m.id], flashed = flash == m.id) { item, value -> action(m, item, value) }
                }
            }
            if (more) item(key = "older") {
                TextButton(onOlder, modifier = Modifier.fillMaxWidth()) { Text("Load older") }
            }
        }
        if (!following && rows.isNotEmpty()) {
            Button({
                following = true
                latestChanged(true)
                scope.launch { state.animateScrollToItem(0) }
            }, Modifier.align(Alignment.BottomEnd).padding(12.dp), shape = Web.control) { Text("Jump to latest") }
        }
    }
}

@Composable
private fun TimelineDivider(label: String, color: Color) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        HorizontalDivider(Modifier.weight(1f), color = Web.border)
        Text(label, Modifier.padding(horizontal = 10.dp), color = color, style = MaterialTheme.typography.labelMedium)
        HorizontalDivider(Modifier.weight(1f), color = Web.border)
    }
}

@Composable
private fun ChatMessageRow(api: Api, workspace: String, agents: List<Agent>, m: Message, grouped: Boolean, user: String, admin: Boolean, saved: Boolean,
                           followed: Boolean, onThread: ((Message) -> Unit)?, onFile: (Message, Attachment) -> Unit,
                           collapseImages: Boolean, badge: ThreadEntry?, flashed: Boolean, action: (MessageAction, String?) -> Unit) {
    val system = m.authorKind == "system"
    val context = LocalContext.current
    val mine = m.authorKind == "human" && m.authorId == user
    var menu by remember { mutableStateOf(false) }
    var showImages by remember(collapseImages) { mutableStateOf(!collapseImages) }
    Row(Modifier.fillMaxWidth().background(when {
        flashed -> Web.errorFill
        m.pinned -> Web.surface2
        else -> Color.Transparent
    })
        .padding(start = 14.dp, end = 8.dp, top = if (grouped) 2.dp else 7.dp, bottom = 3.dp)) {
        Box(Modifier.width(42.dp).padding(top = 2.dp), contentAlignment = Alignment.TopStart) {
            when {
                system -> Text("●", color = Web.muted)
                !grouped -> ChatAvatar(api, m.authorId, m.authorName, m.authorKind, agents.find { it.id == m.authorId }?.avatar.orEmpty())
                else -> Text(time(m.ts), color = Web.muted, style = MaterialTheme.typography.labelSmall, maxLines = 1)
            }
        }
        Column(Modifier.weight(1f).padding(start = 4.dp)) {
            if (m.pinned || saved) {
                Text(listOfNotNull("📌 Pinned".takeIf { m.pinned }, "🔖 Saved".takeIf { saved }).joinToString(" · "),
                    color = Web.muted, style = MaterialTheme.typography.labelMedium)
            }
            if (!grouped && !system) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val author = if (!system) Modifier.clickable { action(MessageAction.Profile, null) } else Modifier
                    Text(m.authorName, author, fontWeight = FontWeight.Bold)
                    if (m.authorKind == "agent") Text("AI", color = Web.muted, style = MaterialTheme.typography.labelSmall)
                    Text(time(m.ts), color = Web.muted, style = MaterialTheme.typography.labelSmall)
                }
            }
            m.priority?.let { Text(if (it == "urgent") "Urgent" else "Important", color = Web.errorInk,
                style = MaterialTheme.typography.labelMedium) }
            if (m.deleted) Text("(message deleted)", color = Web.muted)
            else {
                if (m.text.isNotEmpty()) {
                    ChatBody(m.text)
                    ChatLinkPreview(api, m.text)
                }
                if (m.editedAt > 0L) Text("(edited)", Modifier.clickable { action(MessageAction.History, null) },
                    color = Web.muted, style = MaterialTheme.typography.labelMedium)
                val images = m.files.count { it.image }
                if (images > 0) TextButton({ showImages = !showImages }) {
                    Text((if (showImages) "▾ Hide " else "▸ Show ") + if (images == 1) "image" else "$images images")
                }
                m.files.forEach { file ->
                    if (!file.image) ChatFileCard(file) { onFile(m, file) }
                    else if (showImages) ChatImage(api, workspace, file) { onFile(m, file) }
                    else TextButton({ onFile(m, file) }, contentPadding = PaddingValues(0.dp)) { Text("🖼 " + file.name) }
                }
                if (m.requestAck) Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton({ action(MessageAction.Ack, null) }) { Text(if (user in m.acks) "✓ Acknowledged" else "✓ Acknowledge") }
                    if (m.acks.isNotEmpty()) Text(m.acks.size.toString() + " acknowledged", color = Web.muted)
                }
                if (m.reactions.isNotEmpty()) {
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        m.reactions.forEach { (emoji, users) ->
                            FilterChip(user in users, { action(MessageAction.React, emoji) },
                                label = { Text(emoji + " " + users.size) },
                                modifier = Modifier.semantics { contentDescription = emoji + " · " + users.joinToString() })
                        }
                    }
                }
            }
            if (onThread != null && m.replies > 0) {
                TextButton({ onThread(m) }) {
                    ReplyAvatars(api, agents, m)
                    Spacer(Modifier.width(6.dp))
                    Text(m.replies.toString() + if (m.replies == 1) " reply" else " replies")
                    if (m.repliesLastTs > 0L) Text("Last reply " + time(m.repliesLastTs), Modifier.padding(start = 6.dp),
                        color = Web.muted, style = MaterialTheme.typography.labelSmall)
                    if (badge != null && badge.unread > 0) Badge(Modifier.padding(start = 6.dp),
                        containerColor = if (badge.mentioned) Web.error else Web.accent) { Text(badge.unread.toString()) }
                }
            }
        }
        if (!system && !m.deleted) {
            Box {
                TextButton({ menu = true }, Modifier.width(40.dp).semantics { contentDescription = "More actions" },
                    contentPadding = PaddingValues(0.dp)) { Text("⋯") }
                DropdownMenu(menu, { menu = false }) {
                    fun run(item: MessageAction, value: String? = null) { menu = false; action(item, value) }
                    val recent = remember { recentEmoji(context) }
                    Row(Modifier.padding(horizontal = 8.dp)) {
                        (recent + quickReactions).distinct().take(3).forEach { emoji ->
                            GlyphButton(emoji, "React $emoji") { run(MessageAction.React, emoji) }
                        }
                        GlyphButton("☺", "Add reaction") { run(MessageAction.React) }
                        if (onThread != null) GlyphButton("↩", "Reply in thread to " + m.authorName) { menu = false; onThread(m) }
                    }
                    if (m.thread == null) {
                        DropdownMenuItem({ Text(if (followed) "Unfollow thread" else "Follow thread") },
                            { run(MessageAction.Follow, (!followed).toString()) })
                        if (!m.channel.startsWith("tasks")) DropdownMenuItem({ Text("Mark as unread") }, { run(MessageAction.Unread) })
                    }
                    DropdownMenuItem({ Text("Remind me…") }, { run(MessageAction.Remind) })
                    DropdownMenuItem({ Text("Forward…") }, { run(MessageAction.Forward) })
                    DropdownMenuItem({ Text("Copy text") }, { run(MessageAction.CopyText) })
                    DropdownMenuItem({ Text("Copy link") }, { run(MessageAction.CopyLink) })
                    DropdownMenuItem({ Text(if (m.pinned) "Unpin" else "Pin to channel") }, { run(MessageAction.Pin) })
                    DropdownMenuItem({ Text(if (saved) "Remove from saved" else "Save") }, { run(MessageAction.Save) })
                    if (mine) DropdownMenuItem({ Text("Edit message") }, { run(MessageAction.Edit) })
                    if (mine || admin) DropdownMenuItem({ Text("Delete message") }, { run(MessageAction.Delete) })
                }
            }
        }
    }
}

internal fun recentEmoji(context: android.content.Context) =
    context.getSharedPreferences("chat-emoji", 0).getString("recent", "").orEmpty().split('|').filter { it.isNotBlank() }

internal fun noteReaction(context: android.content.Context, glyph: String) {
    val recent = (listOf(glyph) + recentEmoji(context)).distinct().take(12)
    context.getSharedPreferences("chat-emoji", 0).edit().putString("recent", recent.joinToString("|")).apply()
}

internal fun savedRef(m: Message) = json("id" to m.id, "channel" to m.channel, "text" to m.text.take(400),
    "author" to json("kind" to m.authorKind, "id" to m.authorId, "name" to m.authorName), "ts" to m.ts).apply {
    if (m.thread != null) put("thread", m.thread)
}

@Composable
internal fun ForwardMessage(api: Api, nav: Nav, ws: Workspace, m: Message, channels: List<Channel>,
                            close: () -> Unit, done: (String, JSONObject) -> Unit) {
    val targets = channels.filterNot { it.archived }
    var to by remember { mutableStateOf(targets.firstOrNull { it.id != m.channel }?.id.orEmpty()) }
    var note by remember { mutableStateOf("") }
    val from = channels.find { it.id == m.channel }?.label ?: "#" + m.channel
    ActionDialog("Forward message", "Forward", nav, close, enabled = to.isNotEmpty(), perform = {
        val quoted = m.text.lines().joinToString("\n") { "> " + it }
        val prefix = if (note.isBlank()) "" else note.trim() + "\n\n"
        val text = (prefix + "> **" + m.authorName + "** in " + from + ":\n" + quoted).take(8000)
        val body = json("text" to text)
        if (m.files.isNotEmpty()) body.put("files", JSONArray(m.files.map { it.path.substringAfterLast('/') }))
        val result = JSONObject(api.post("api/workspaces/" + enc(ws.id) + "/channels/" + enc(to) + "/messages", body))
        done(to, result)
    }) {
        Choice("To", to, targets.map { it.id to it.label }) { to = it }
        OutlinedTextField(note, { note = it.take(2000) }, label = { Text("Add a note (optional)") },
            maxLines = 3, modifier = Modifier.fillMaxWidth())
        Text(m.authorName + " · " + m.text.take(300), color = Web.muted)
    }
}

@Composable
internal fun EditMessage(m: Message, nav: Nav, close: () -> Unit, save: suspend (String) -> Unit) {
    var text by remember { mutableStateOf(m.text) }
    ActionDialog("Edit message", "Save", nav, close, enabled = text.isNotBlank(), perform = { save(text.trim()) }) {
        OutlinedTextField(text, { text = it.take(8000) }, modifier = Modifier.fillMaxWidth(), maxLines = 8)
    }
}

@Composable
internal fun EditHistory(m: Message, close: () -> Unit) {
    val formatter = DateFormat.getDateTimeInstance()
    AlertDialog(onDismissRequest = close, title = { Text("Edit history") }, text = {
        Column(Modifier.heightIn(max = 350.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            (m.history + (m.editedAt to m.text)).forEachIndexed { index, (ts, text) ->
                val prefix = if (index == m.history.size) "Now · " else ""
                Text(prefix + formatter.format(Date(ts)), color = Web.muted)
                Text(text)
            }
        }
    }, confirmButton = { TextButton(close) { Text("Close") } })
}

@Composable
internal fun HumanProfile(api: Api, nav: Nav, message: Message, close: () -> Unit) {
    var status by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(message.authorId) {
        status = apiAttempt(nav, {}) { JSONObject(api.get("api/users/" + enc(message.authorId) + "/status")) }
    }
    val presence = when (status?.optString("state")) {
        "online" -> "Online"
        "away" -> "Away"
        "dnd" -> "Do not disturb"
        "offline" -> "Offline"
        else -> null
    }
    AlertDialog(onDismissRequest = close, title = { Text(message.authorName) }, text = {
        Column {
            Text("@" + message.authorId, color = Web.muted)
            presence?.let { Text(it) }
            status?.str("text")?.let { Text(status?.str("emoji").orEmpty() + " " + it) }
        }
    }, confirmButton = { TextButton(close) { Text("Close") } })
}
