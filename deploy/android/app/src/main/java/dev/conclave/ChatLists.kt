package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

internal data class ThreadEntry(val root: Message, val unread: Int, val mentioned: Boolean)
internal fun parseThreads(data: String) = JSONArray(data).objects {
    ThreadEntry(Parse.message(it.getJSONObject("root")), it.optInt("unread"), it.optBoolean("mentioned"))
}

private fun place(channels: List<Channel>, id: String) =
    channels.find { it.id == id }?.label ?: if (id.startsWith("dm-")) id else "#$id"

private fun stamp(ts: Long) = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(ts))

@Composable
private fun ListHint(text: String) = Text(text, Modifier.padding(16.dp), color = Web.muted)

@Composable
private fun ResultRow(api: Api, m: Message, channels: List<Channel>, agents: List<Agent>, open: () -> Unit,
                      highlight: Regex? = null, badge: ThreadEntry? = null) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 3.dp).border(1.dp, Web.border, Web.control)
        .clickable(onClick = open).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(place(channels, m.channel) + if (m.thread != null) " · in a thread" else "", color = Web.accent,
            style = MaterialTheme.typography.labelMedium)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            ChatAvatar(api, m.authorId, m.authorName, m.authorKind, agents.find { it.id == m.authorId }?.avatar.orEmpty(), 20.dp)
            Text(m.authorName, style = MaterialTheme.typography.labelLarge)
            Text(stamp(m.ts), color = Web.muted, style = MaterialTheme.typography.labelSmall)
            if (badge != null && badge.unread > 0) Badge(containerColor = if (badge.mentioned) Web.error else Web.accent) {
                Text(badge.unread.toString())
            }
        }
        val limit = if (badge != null) 200 else 240
        val text = if (m.deleted) "(message deleted)" else m.text.let { if (it.length > limit) it.take(limit - 1) + "…" else it }
        Text(marked(text, highlight), color = Color(0xFF475569))
        if (badge != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            ReplyAvatars(api, agents, m)
            Text(m.replies.toString() + (if (m.replies == 1) " reply" else " replies") + " · last " + stamp(m.repliesLastTs),
                color = Web.muted, style = MaterialTheme.typography.labelMedium)
        }
    }
}

private fun marked(text: String, highlight: Regex?) = buildAnnotatedString {
    var start = 0
    highlight?.findAll(text)?.forEach { match ->
        append(text.substring(start, match.range.first))
        withStyle(SpanStyle(background = Color(0xFFFFF2BF))) { append(match.value) }
        start = match.range.last + 1
    }
    append(text.substring(start))
}

@Composable
private fun MessageResults(api: Api, rows: List<Message>?, empty: String, channels: List<Channel>, agents: List<Agent>,
                           jump: (Message) -> Unit, highlight: Regex? = null) {
    LazyColumn(Modifier.fillMaxSize()) {
        if (rows.isNullOrEmpty()) item { ListHint(if (rows == null) "Searching…" else empty) }
        items(rows.orEmpty()) { m -> ResultRow(api, m, channels, agents, { jump(m) }, highlight) }
    }
}

private val fileTypes = listOf(
    "All types" to "",
    "Images" to "png jpg jpeg gif webp",
    "Documents" to "pdf docx pptx md txt",
    "Spreadsheets" to "xlsx csv tsv",
    "Data and code" to "json yaml yml xml log",
    "Archives" to "zip",
)
private val queryFilters = Regex("""\b(from|in|on|before|after):\S+""", RegexOption.IGNORE_CASE)
private val searchFilter = Regex("""(?:^|\s)(from|in):(\S*)$""", RegexOption.IGNORE_CASE)

@Composable
internal fun WorkspaceSearch(api: Api, nav: Nav, ws: Workspace, user: String, channels: List<Channel>, agents: List<Agent>,
                             initial: String, modifier: Modifier, close: () -> Unit, jump: (Message) -> Unit,
                             openFile: (List<Message>, Message, Attachment) -> Unit) {
    val historyKey = "search:$user:${ws.id}"
    var history by remember(historyKey) {
        mutableStateOf(runCatching { JSONArray(api.deviceText(historyKey) ?: "[]").strings() }.getOrDefault(emptyList()))
    }
    var input by remember(initial) { mutableStateOf(TextFieldValue(initial, TextRange(initial.length))) }
    var query by remember(initial) { mutableStateOf(initial.trim()) }
    var revision by remember { mutableIntStateOf(0) }
    var files by remember { mutableStateOf(false) }
    var type by remember { mutableIntStateOf(0) }
    var menu by remember { mutableStateOf(false) }
    var rows by remember { mutableStateOf<List<Message>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    fun search(value: String) {
        val next = value.trim()
        if (next.isEmpty()) return
        history = (listOf(next) + history.filterNot { it == next }).take(5)
        api.saveDeviceText(historyKey, JSONArray(history).toString())
        query = next
        revision++
    }
    LaunchedEffect(initial) {
        focus.requestFocus()
        if (initial.isNotBlank()) search(initial)
    }
    LaunchedEffect(query, files, revision) {
        if (query.isBlank()) return@LaunchedEffect
        rows = null
        error = null
        rows = apiAttempt(nav, { error = it }) {
            JSONArray(api.get("api/workspaces/" + enc(ws.id) + "/search?q=" + enc(query) + if (files) "&files=1" else ""))
                .objects(Parse::message)
        }
    }
    val token = searchFilter.find(input.text)
    val highlight = remember(query) {
        queryFilters.replace(query, " ").replace(Regex("[\"*]"), " ").split(Regex("""\s+"""))
            .filter { it.length > 1 }.takeIf { it.isNotEmpty() }
            ?.joinToString("|") { Regex.escape(it) }?.toRegex(RegexOption.IGNORE_CASE)
    }
    Column(modifier.background(Web.surface)) {
        Bar(if (query.isBlank()) "Search ${ws.name}" else "Results for “$query”", null, null) {
            ShellIcon("Close", CLOSE_ICON, onClick = close)
        }
        Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(input, { if (it.text.length <= 200) input = it }, Modifier.weight(1f).focusRequester(focus),
                placeholder = { Text("Search ${ws.name}…") }, singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { search(input.text) }),
                shape = Web.control)
            TextButton({ search(input.text) }, enabled = input.text.isNotBlank()) { Text("Search") }
        }
        if (input.text.isBlank()) {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp)) {
                listOf("from:" to "from: a person or agent", "in:" to "in: a channel or DM",
                    "on:" to "on: a day, YYYY-MM-DD", "before:" to "before: a day", "after:" to "after: a day").forEach { (prefix, label) ->
                    TextButton({ input = TextFieldValue(prefix, TextRange(prefix.length)) }) { Text(label) }
                }
            }
            if (history.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp)) {
                history.forEach { recent ->
                    TextButton({ input = TextFieldValue(recent, TextRange(recent.length)); search(recent) }) { Text(recent) }
                }
            }
        } else if (token != null) {
            val people = listOf(user to "$user (you)") + agents.map { it.id to it.name }
            val places = channels.map { (it.agentId ?: it.id) to (if (it.agentId == null) it.label else "@${it.label} (DM)") }
            val prefix = token.groupValues[2].trimStart('@', '#', '~')
            val suggestions = (if (token.groupValues[1].equals("from", true)) people else places)
                .filter { it.first.startsWith(prefix, true) || it.second.startsWith(prefix, true) }.take(8)
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp)) {
                suggestions.forEach { (id, label) ->
                    TextButton({
                        val next = input.text.dropLast(token.groupValues[2].length) + id + " "
                        if (next.length <= 200) input = TextFieldValue(next, TextRange(next.length))
                    }) { Text(label) }
                }
            }
        }
        error?.let { ErrorBanner(it) }
        if (query.isNotBlank()) {
            Row(Modifier.padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                FilterChip(!files, { files = false }, { Text("Messages") })
                FilterChip(files, { files = true }, { Text("Files") })
            }
            if (files) {
                Box(Modifier.padding(horizontal = 12.dp)) {
                    TextButton({ menu = true }) { Text("Type · " + fileTypes[type].first) }
                    DropdownMenu(menu, { menu = false }) {
                        fileTypes.forEachIndexed { i, entry -> DropdownMenuItem({ Text(entry.first) }, { type = i; menu = false }) }
                    }
                }
                val visible = rows.orEmpty().flatMap { m -> m.files.filter { file ->
                    type == 0 || file.name.substringAfterLast('.').lowercase() in fileTypes[type].second.split(' ')
                }.map { ChatFile(m, it) } }
                LazyColumn(Modifier.fillMaxSize()) {
                    if (visible.isEmpty() && error == null) item { ListHint(if (rows == null) "Searching…" else "No files match.") }
                    items(visible) { (m, file) ->
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                TextButton({ openFile(rows.orEmpty(), m, file) }) { Text(marked("📎 " + file.name, highlight)) }
                                Text(place(channels, m.channel) + " · " + m.authorName + " · " + stamp(m.ts), color = Web.muted)
                            }
                            TextButton({ jump(m) }) { Text("Go to message") }
                        }
                        HorizontalDivider(color = Web.border)
                    }
                }
            } else if (error == null) MessageResults(api, rows,
                "No messages match. Try fewer words, a word* prefix, or from: in: on: before: after:.", channels, agents, jump, highlight)
        }
    }
}

@Composable
internal fun JumpTo(channels: List<Channel>, lastTs: Map<String, Long>, unread: Map<String, Int>,
                    close: () -> Unit, pick: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    var index by remember(query) { mutableIntStateOf(0) }
    val term = query.trim().trimStart('#', '@', '~')
    val visible = channels.filter { it.label.contains(term, ignoreCase = true) }
        .sortedWith(compareBy<Channel> { it.label.indexOf(term, ignoreCase = true) }
            .thenByDescending { lastTs[it.id] ?: 0L }).take(12)
    val focus = remember { FocusRequester() }
    fun choose() { visible.getOrNull(index)?.let { pick(it.id) } }
    AlertDialog(onDismissRequest = close, title = { Text("Jump to") }, text = {
        Column {
            LaunchedEffect(Unit) { focus.requestFocus() }
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().focusRequester(focus).onPreviewKeyEvent {
                if (it.type != KeyEventType.KeyDown || visible.isEmpty()) false
                else when (it.key) {
                    Key.DirectionDown -> { index = (index + 1) % visible.size; true }
                    Key.DirectionUp -> { index = Math.floorMod(index - 1, visible.size); true }
                    Key.Enter, Key.NumPadEnter -> { choose(); true }
                    else -> false
                }
            }, placeholder = { Text("Jump to…") }, singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { choose() }))
            LazyColumn(Modifier.heightIn(max = 360.dp)) {
                if (visible.isEmpty()) item { ListHint("Nothing called “$query”.") }
                items(visible) { ch ->
                    TextButton({ pick(ch.id) }, Modifier.fillMaxWidth().background(if (visible.indexOf(ch) == index) Web.surface2 else Web.surface)) {
                        Text(if (ch.agentId == null) "#" else "@", Modifier.padding(end = 8.dp))
                        Text(ch.label.removePrefix("#"), Modifier.weight(1f),
                            fontWeight = if (ch.id in unread) FontWeight.Bold else FontWeight.Normal)
                    }
                }
            }
            Text("↑ ↓ to move · Enter to open · Esc to close", color = Web.muted, style = MaterialTheme.typography.bodySmall)
        }
    }, confirmButton = { TextButton(close) { Text("Close") } })
}

@Composable
internal fun WorkspaceListPane(
    api: Api, nav: Nav, ws: Workspace, kind: String, modifier: Modifier, channels: List<Channel>, agents: List<Agent>,
    threads: List<ThreadEntry>?, saved: List<Message>, drafts: List<Pair<String, String>>, generation: Int,
    wide: Boolean, toggleWide: (() -> Unit)?, close: () -> Unit, jump: (String, String?, String?) -> Unit,
    openFile: (List<Message>, Message, Attachment) -> Unit, openLink: (String) -> Unit, mark: (List<ThreadEntry>) -> Unit,
) {
    val base = "api/workspaces/" + enc(ws.id)
    var rows by remember(kind) { mutableStateOf<List<Message>?>(null) }
    var scheduled by remember(kind) { mutableStateOf<List<JSONObject>?>(null) }
    var error by remember(kind) { mutableStateOf<String?>(null) }
    var unreadOnly by remember { mutableStateOf(false) }
    var cancelling by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(kind, base, generation, if (kind == "Workspace files") channels.map { it.id } else null) {
        error = null
        when (kind) {
            "Recent mentions" -> rows = apiAttempt(nav, { error = it }) {
                JSONArray(api.get("$base/mentions")).objects(Parse::message)
            }
            "Scheduled" -> scheduled = apiAttempt(nav, { error = it }) {
                JSONArray(api.get("api/me/scheduled?ws=" + enc(ws.id))).objects { it }
            }
            "Workspace files" -> rows = apiAttempt(nav, { error = it }) {
                coroutineScope {
                    channels.map { ch -> async { Parse.messages(api.get("$base/channels/" + enc(ch.id) + "/messages?limit=100")) } }
                        .awaitAll().flatten().sortedByDescending { it.ts }
                }
            }
        }
    }
    fun go(m: Message) = jump(m.channel, m.id, m.thread)
    Column(modifier.background(Web.surface)) {
        Bar(if (kind == "Workspace files") "Files and links" else kind, ws.name, null) {
            if (toggleWide != null) PanelWidthButton(wide, toggleWide)
            ShellIcon("Close", CLOSE_ICON, onClick = close)
        }
        error?.let { ErrorBanner(it) }
        when (kind) {
            "Threads" -> {
                val unread = threads.orEmpty().filter { it.unread > 0 }
                val visible = if (unreadOnly) unread else threads.orEmpty()
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(!unreadOnly, { unreadOnly = false }, { Text("All your threads") })
                    FilterChip(unreadOnly, { unreadOnly = true }, { Text("Unreads" + if (unread.isEmpty()) "" else " (${unread.size})") })
                    TextButton({ mark(unread) }, enabled = unread.isNotEmpty()) { Text("Mark all as read") }
                }
                LazyColumn(Modifier.fillMaxSize()) {
                    if (visible.isEmpty()) item {
                        ListHint(when {
                            threads == null -> "Loading…"
                            unreadOnly -> "No unread threads."
                            else -> "No threads yet. Reply in a thread, or follow one from a message’s ⋯ menu."
                        })
                    }
                    items(visible) { t ->
                        val root = t.root
                        ResultRow(api, root, channels, agents, { jump(root.channel, null, root.id) }, badge = t)
                    }
                }
            }
            "Recent mentions" -> MessageResults(api, rows, "Nobody has mentioned you here yet.", channels, agents, ::go)
            "Saved" -> MessageResults(api, saved, "Nothing saved. Use a message's ⋯ menu to save it.", channels, agents, ::go)
            "Workspace files" -> FileLinks(rows, "No files or links in recent messages.", channels, ::go, openFile, openLink)
            "Drafts" -> LazyColumn(Modifier.fillMaxSize()) {
                if (drafts.isEmpty()) item { ListHint("No unsent messages.") }
                items(drafts) { (key, text) ->
                    val parts = key.split(':', limit = 2)
                    Column(Modifier.fillMaxWidth().clickable { jump(parts[0], null, parts.getOrNull(1)) }.padding(16.dp)) {
                        Text(place(channels, parts[0]) + if (parts.size > 1) " · in a thread" else "", color = Web.accent)
                        Text(text.take(240))
                    }
                    HorizontalDivider(color = Web.border)
                }
            }
            "Scheduled" -> LazyColumn(Modifier.fillMaxSize()) {
                if (scheduled.isNullOrEmpty() && error == null) item {
                    ListHint(if (scheduled == null) "Loading…" else "No scheduled messages. Use ▾ next to Send to schedule one.")
                }
                items(scheduled.orEmpty(), key = { it.optString("id") }) { post ->
                    val id = post.getString("id")
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                        val channel = post.optString("channel")
                        val thread = post.str("thread")
                        Text(place(channels, channel) + (if (thread == null) "" else " · in a thread") + " · " + stamp(post.optLong("at")),
                            Modifier.clickable { jump(channel, null, thread) }, color = Web.accent)
                        Text(post.optString("text").take(240))
                        TextButton({
                            cancelling = id
                            scope.launch {
                                if (apiAttempt(nav, { error = it }) { api.delete("api/me/scheduled/" + enc(id)) } != null) {
                                    scheduled = scheduled.orEmpty().filterNot { it.optString("id") == id }
                                }
                                cancelling = null
                            }
                        }, enabled = cancelling == null) { Text("Cancel") }
                    }
                    HorizontalDivider(color = Web.border)
                }
            }
        }
    }
}

private val chatUrls = Regex("""https?://[^\s<>()]+""")

@Composable
internal fun FileLinks(rows: List<Message>?, empty: String, channels: List<Channel>, jump: (Message) -> Unit,
                       openFile: (List<Message>, Message, Attachment) -> Unit, openLink: (String) -> Unit) {
    val visible = rows.orEmpty().filter { !it.deleted && (it.files.isNotEmpty() || chatUrls.containsMatchIn(it.text)) }
    LazyColumn(Modifier.fillMaxSize()) {
        if (visible.isEmpty()) item { ListHint(if (rows == null) "Loading…" else empty) }
        items(visible) { m ->
            Column(Modifier.padding(horizontal = 12.dp, vertical = 4.dp)) {
                m.files.forEach { file -> TextButton({ openFile(rows.orEmpty(), m, file) }) { Text("📎 " + file.name) } }
                chatUrls.findAll(m.text).map { it.value.trimEnd('.', ',', ')') }.distinct().forEach { url ->
                    TextButton({ openLink(url) }) { Text("🔗 " + url) }
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(place(channels, m.channel) + " · " + m.authorName + " · " + stamp(m.ts),
                        Modifier.weight(1f), color = Web.muted)
                    TextButton({ jump(m) }) { Text("Go to message") }
                }
            }
            HorizontalDivider(color = Web.border)
        }
    }
}


@Composable
internal fun PanelWidthButton(wide: Boolean, toggle: () -> Unit) {
    GlyphButton(if (wide) "⇥" else "⤢", if (wide) "Back to side panel" else "Open full width", click = toggle)
}
