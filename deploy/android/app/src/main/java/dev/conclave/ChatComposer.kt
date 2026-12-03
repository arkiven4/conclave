@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package dev.conclave

import android.content.ContentResolver
import android.content.Context
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import java.io.IOException
import java.text.DateFormat
import java.util.Calendar
import java.util.Date
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject

internal data class ChatEmoji(val glyph: String, val names: List<String>, val category: String) {
    val name get() = names.first()
}

@Composable
internal fun rememberChatEmoji(): List<ChatEmoji> {
    val context = LocalContext.current
    return remember(context) {
        context.assets.open("chat-emoji.txt").bufferedReader().useLines { lines ->
            lines.map {
                val (category, value) = it.split('\t', limit = 2)
                val parts = value.split(' ')
                ChatEmoji(parts.first(), parts.drop(1), category)
            }.toList()
        }
    }
}

private fun List<ChatEmoji>.search(query: String): List<ChatEmoji> {
    val q = query.trim().removePrefix(":").lowercase()
    return filter { it.names.any { name -> q in name } }.sortedBy { e -> e.names.none { it.startsWith(q) } }
}

internal val quickReactions = listOf("👍", "❤️", "😄", "🎉", "👀", "🙏", "✅", "🚀")

@Composable
internal fun EmojiDialog(title: String, emoji: List<ChatEmoji>, close: () -> Unit, pick: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    val context = LocalContext.current
    val recent = remember(context) {
        recentEmoji(context).take(9).map { glyph ->
            emoji.firstOrNull { it.glyph == glyph } ?: ChatEmoji(glyph, listOf(glyph), "")
        }
    }
    val groups = remember(emoji, query, recent) {
        if (query.isNotBlank()) mapOf("" to emoji.search(query).take(80))
        else buildMap {
            if (recent.isNotEmpty()) put("Recently used", recent)
            putAll(emoji.groupBy { it.category })
        }
    }
    AlertDialog(onDismissRequest = close, title = { Text(title) }, text = {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            WebField(query, { query = it }, placeholder = { Text("Search emoji") }, singleLine = true)
            if (groups.values.all { it.isEmpty() }) Text("No emoji called “$query”.")
            LazyVerticalGrid(GridCells.Adaptive(48.dp), Modifier.heightIn(max = 230.dp)) {
                groups.forEach { (category, entries) ->
                    if (category.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
                        Text(category, Modifier.padding(top = 8.dp), color = Web.muted)
                    }
                    items(entries) { e ->
                        QuietButton({ pick(e.glyph) }, Modifier.semantics { contentDescription = e.name },
                            contentPadding = PaddingValues(4.dp)) { Text(e.glyph, style = MaterialTheme.typography.titleLarge) }
                    }
                }
            }
        }
    }, confirmButton = { QuietButton(close) { Text("Close") } })
}

private data class Format(val label: String, val glyph: String, val prefix: String, val suffix: String = "", val line: Boolean = false)
private val formats = listOf(
    Format("Bold", "B", "**", "**"), Format("Italic", "I", "_", "_"), Format("Strikethrough", "S", "~~", "~~"),
    Format("Heading", "H", "### ", line = true), Format("Link", "🔗", "[", "](https://)"),
    Format("Code", "</>", "\u0060", "\u0060"), Format("Quote", "❝", "> ", line = true),
    Format("Bulleted list", "•", "- ", line = true), Format("Numbered list", "1.", "1. ", line = true),
)
internal val slashHelp = listOf(
    "/meeting" to "start a meeting in this channel",
    "/goal @agent text" to "give an agent a goal",
    "/learn @agent text" to "teach an agent a skill",
    "/search words" to "search this workspace",
    "/stop" to "emergency stop: every agent",
    "/help" to "this list",
)
internal val chatCommand = Regex("""^/(\w+)\s*([\s\S]*)$""")

private val completion = Regex("""(?:^|\s)([@#~:])([\w+-]{0,40})$""")
private val shortcode = Regex(""":([a-z0-9_+-]{1,40}):""", RegexOption.IGNORE_CASE)
private const val maxMessage = 8000
private const val fileLimit = 25L * 1024 * 1024

private data class Upload(val id: String, val label: String, val name: String? = null, val percent: Int? = null, val error: String? = null)

private fun fileBody(resolver: ContentResolver, uri: Uri, size: Long, progress: (Int) -> Unit): RequestBody {
    val mediaType = resolver.getType(uri)?.toMediaTypeOrNull()
    return object : RequestBody() {
        override fun contentLength() = size
        override fun contentType() = mediaType
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) {
            val input = resolver.openInputStream(uri) ?: throw IOException("Upload failed")
            input.use {
                val buffer = ByteArray(8192)
                var sent = 0L
                var previous = -1
                while (true) {
                    val n = it.read(buffer)
                    if (n < 0) break
                    sent += n
                    if (sent > fileLimit) throw IOException("That file is over 25 MB")
                    sink.write(buffer, 0, n)
                    val percent = if (size > 0) ((sent * 100 / size).toInt()).coerceIn(0, 100) else 0
                    if (percent != previous) {
                        previous = percent
                        if (size > 0) progress(percent)
                    }
                }
            }
        }
    }
}

@Composable
internal fun ChatComposer(api: Api, nav: Nav, user: String, workspace: String, channel: String, thread: String?,
                          hint: String, draft: String?, agents: List<Agent>, channels: List<Channel>,
                          enabled: Boolean = true, shortcut: (@Composable () -> Unit)? = null,
                          onDraft: (String, String) -> Unit,
                          onCommand: (suspend (String) -> Boolean)? = null,
                          onSent: suspend (JSONObject) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val resolver = context.contentResolver
    val emoji = rememberChatEmoji()
    val draftKey = listOfNotNull(workspace, channel, thread).joinToString(":")
    val pendingKey = "draft:$user:$draftKey"
    val initial = remember(pendingKey) { api.deviceText(pendingKey) ?: draft.orEmpty() }
    var edited by remember(pendingKey) { mutableStateOf(false) }
    var value by remember(pendingKey) { mutableStateOf(TextFieldValue(initial, TextRange(initial.length))) }
    var attachments by remember(pendingKey) { mutableStateOf<List<Upload>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var status by remember { mutableStateOf<String?>(null) }
    var formatting by remember { mutableStateOf(api.deviceInt("hideChatFormatting") == 0) }
    var ctrlEnter by remember { mutableStateOf(api.deviceInt("chatCtrlEnter") == 1) }
    var preview by remember { mutableStateOf(false) }
    var popup by remember { mutableStateOf("") }
    var priority by remember { mutableStateOf("") }
    var ack by remember { mutableStateOf(false) }
    var retryAt by remember { mutableStateOf<Long?>(null) }

    fun change(next: TextFieldValue) {
        if (next.text.length > maxMessage) return
        if (next.text != value.text) {
            edited = true
            api.saveDeviceText(pendingKey, next.text)
            onDraft(draftKey, next.text)
        }
        value = next
    }

    LaunchedEffect(draft, pendingKey) {
        if (!edited && api.deviceText(pendingKey) == null && draft != null && draft != value.text) {
            value = TextFieldValue(draft, TextRange(draft.length))
        }
    }
    LaunchedEffect(value.text, pendingKey) {
        val pending = api.deviceText(pendingKey) ?: return@LaunchedEffect
        delay(if (pending.isEmpty()) 0 else 800)
        apiAttempt(nav, {}) { api.syncDraft(pendingKey, draftKey, pending) }
    }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        uris.take((10 - attachments.size).coerceAtLeast(0)).forEach { uri ->
            val item = Upload(UUID.randomUUID().toString(), "Attachment")
            attachments = attachments + item
            fun update(change: (Upload) -> Upload) {
                attachments = attachments.map { if (it.id == item.id) change(it) else it }
            }
            scope.launch {
                val uploaded = apiAttempt(nav, { cause -> update { it.copy(error = cause) } }) {
                    val info = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
                            if (it.moveToFirst()) (it.getString(0) ?: "file") to (if (it.isNull(1)) -1L else it.getLong(1)) else null
                        } ?: ("file" to -1L)
                    }
                    val (name, size) = info
                    update { it.copy(label = name) }
                    require(size <= fileLimit) { "That file is over 25 MB" }
                    val body = fileBody(resolver, uri, size) { percent -> scope.launch { update { it.copy(percent = percent) } } }
                    JSONObject(api.upload("api/workspaces/" + enc(workspace) + "/files", name, body)).getString("name")
                }
                if (uploaded != null) update { it.copy(name = uploaded, percent = 100) }
            }
        }
    }

    val files = attachments.mapNotNull { it.name }
    val canSend = enabled && !busy && (value.text.isNotBlank() || files.isNotEmpty()) &&
        attachments.none { it.name == null && it.error == null }

    fun submit(at: Long? = null) {
        if (!canSend) return
        val byName = emoji.flatMap { e -> e.names.map { it to e.glyph } }.toMap()
        val body = json("text" to shortcode.replace(value.text.trim()) { byName[it.groupValues[1].lowercase()] ?: it.value })
        if (thread != null) body.put("thread", thread)
        if (files.isNotEmpty()) body.put("files", JSONArray(files))
        if (priority.isNotEmpty()) body.put("priority", priority)
        if (ack) body.put("requestAck", true)
        if (at != null) body.put("at", at)
        retryAt = at
        busy = true
        error = null
        status = null
        popup = ""
        scope.launch {
            var command = false
            val result = apiAttempt(nav, { error = it }) {
                command = files.isEmpty() && at == null && onCommand?.invoke(value.text.trim()) == true
                if (command) JSONObject() else JSONObject(api.post("api/workspaces/" + enc(workspace) + "/channels/" + enc(channel) + "/messages", body))
            }
            if (result != null) {
                change(TextFieldValue())
                attachments = emptyList()
                priority = ""
                ack = false
                preview = false
                val scheduled = result.optJSONObject("scheduled")
                if (scheduled != null) {
                    val whenScheduled = DateFormat.getDateTimeInstance().format(Date(scheduled.optLong("at")))
                    status = "Scheduled for $whenScheduled. See Scheduled in the sidebar to cancel it."
                } else if (!command) apiAttempt(nav, { status = it }) { onSent(result) }
            }
            busy = false
        }
    }

    fun insert(start: Int, end: Int, text: String, selection: TextRange = TextRange(start + text.length)) {
        change(TextFieldValue(value.text.replaceRange(start, end, text), selection))
    }

    val before = value.text.take(value.selection.end)
    val match = completion.find(before)?.takeIf { value.selection.collapsed }
    val query = match?.groupValues?.get(2)?.lowercase().orEmpty()
    val token = match?.groupValues?.get(1)
    val slash = before.takeIf { onCommand != null && value.selection.collapsed && Regex("""^/\w*$""").matches(it) }
    val suggestions = when (token) {
        "@" -> agents.filter { it.id.startsWith(query) || it.name.startsWith(query, ignoreCase = true) }
            .take(6).map { it.name to ("@" + it.name + " ") }
        "#", "~" -> channels.filter { it.agentId == null && !it.archived && it.id.startsWith(query) }
            .take(6).map { it.label to ("~" + it.id + " ") }
        ":" -> if (query.length < 2) emptyList() else emoji.search(query).take(8).map { it.glyph + " :" + it.name + ":" to (it.glyph + " ") }
        else -> emptyList()
    }
    Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 16.dp)) {
        if (slash != null && !preview) {
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                slashHelp.filter { it.first.startsWith(slash) }.forEach { (usage, help) ->
                    QuietButton({
                        val command = usage.substringBefore(' ') + " "
                        insert(0, before.length, command)
                    }) { Text("$usage · $help") }
                }
            }
        }
        if (suggestions.isNotEmpty() && match != null && !preview) {
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                suggestions.forEach { (label, replacement) ->
                    QuietButton({
                        val start = before.length - query.length - 1
                        insert(start, before.length, replacement)
                    }) { Text(label) }
                }
            }
        }
        var focused by remember { mutableStateOf(false) }
        Column(Modifier.fillMaxWidth().background(Web.surface, Web.control)
            .border(Web.stroke, if (focused) Web.borderStrong else Web.border, Web.control)) {
            if (preview) {
                Column(Modifier.heightIn(max = 140.dp).verticalScroll(rememberScrollState()).padding(12.dp)) {
                    ChatBody(value.text, collapse = false)
                }
            } else {
                BasicTextField(value, ::change,
                    modifier = Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused }
                        .semantics { contentDescription = hint }.onPreviewKeyEvent { event ->
                            if (event.key != Key.Enter || event.isShiftPressed || (ctrlEnter && !event.isCtrlPressed)) {
                                return@onPreviewKeyEvent false
                            }
                            if (event.type == KeyEventType.KeyDown) submit()
                            true
                        },
                    enabled = enabled && !busy, maxLines = 5, textStyle = webText(15, line = 22).copy(color = Web.text),
                    cursorBrush = SolidColor(Web.accent),
                    decorationBox = { inner ->
                        Box(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 4.dp)) {
                            if (value.text.isEmpty()) Text(hint, color = Web.muted, style = webText(15, line = 22))
                            inner()
                        }
                    })
            }
            if (attachments.isNotEmpty()) {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                    attachments.forEach { item ->
                        Column(Modifier.padding(end = 8.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(item.label)
                                QuietButton({ attachments = attachments.filterNot { it.id == item.id } }, enabled = !busy) { Text("Remove") }
                            }
                            if (item.error != null) Text(item.error, color = Web.errorInk)
                            else if (item.name == null) {
                                val percent = item.percent
                                if (percent != null) {
                                    LinearProgressIndicator(progress = { percent / 100f }, modifier = Modifier.width(100.dp))
                                    Text(percent.toString() + "%", color = Web.muted)
                                } else {
                                    LinearProgressIndicator(Modifier.width(100.dp))
                                    Text("Uploading…", color = Web.muted)
                                }
                            }
                        }
                    }
                }
            }
            if (enabled) {
                FlowRow(Modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, top = 4.dp, bottom = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    GlyphButton("+", "Attach files", enabled = !busy && attachments.size < 10) { picker.launch("*/*") }
                    GlyphButton("Aa", if (formatting) "Hide formatting" else "Show formatting", active = formatting) {
                        formatting = !formatting
                        api.saveDeviceInt("hideChatFormatting", if (formatting) 0 else 1)
                    }
                    if (formatting && !preview) {
                        formats.forEach { format ->
                            GlyphButton(format.glyph, format.label, enabled = !busy) {
                                val start = value.selection.min
                                val end = value.selection.max
                                if (format.line) {
                                    val from = value.text.lastIndexOf('\n', start - 1) + 1
                                    val marked = value.text.substring(from, end).split('\n').mapIndexed { index, line ->
                                        (if (format.prefix == "1. ") (index + 1).toString() + ". " else format.prefix) + line
                                    }.joinToString("\n")
                                    insert(from, end, marked)
                                } else {
                                    val marked = format.prefix + value.text.substring(start, end) + format.suffix
                                    val cursor = TextRange(start + format.prefix.length, end + format.prefix.length)
                                    insert(start, end, marked, cursor)
                                }
                            }
                        }
                    }
                    GlyphButton("🙂", "Emoji", enabled = !busy) { popup = "emoji" }
                    GlyphButton("!", "Message priority", enabled = !busy, active = priority.isNotEmpty() || ack) { popup = "priority" }
                    GlyphButton("👁", if (preview) "Back to editing" else "Preview", active = preview) { preview = !preview }
                    QuietButton({
                        ctrlEnter = !ctrlEnter
                        api.saveDeviceInt("chatCtrlEnter", if (ctrlEnter) 1 else 0)
                    }, modifier = Modifier.semantics { contentDescription = "Change how a message is sent" },
                        contentPadding = PaddingValues(horizontal = 4.dp)) {
                        Text(if (ctrlEnter) "Ctrl+Enter to send · Enter for a new line" else "Enter to send · Shift+Enter for a new line",
                            style = MaterialTheme.typography.labelMedium)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(1.dp)) {
                        GlyphButton("➤", "Send", enabled = canSend, primary = true) { submit() }
                        Box {
                            GlyphButton("▾", "Schedule message", enabled = canSend, primary = true) { popup = "schedule" }
                            WebMenu(popup == "schedule", { popup = "" }) {
                                scheduleChoices().forEach { (label, at) ->
                                    WebMenuItem({ Text(label) }, { submit(at) })
                                }
                                WebMenuItem({ Text("Choose a time") }, {
                                    popup = ""
                                    chooseDate(context) { submit(it) }
                                })
                            }
                        }
                    }
                    if (maxMessage - value.text.length <= 1000) Meta((maxMessage - value.text.length).toString() + " left")
                }
            }
        }
        if (shortcut != null) shortcut()
        error?.let {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(it, color = Web.errorInk, modifier = Modifier.weight(1f))
                QuietButton({ submit(retryAt) }, enabled = canSend) { Text("Retry") }
            }
        }
        status?.let { Text(it, color = Web.muted) }
    }
    if (popup == "emoji") EmojiDialog("Insert emoji", emoji, { popup = "" }) {
        popup = ""
        noteReaction(context, it)
        insert(value.selection.min, value.selection.max, it)
    }
    if (popup == "priority") AlertDialog(onDismissRequest = { popup = "" }, title = { Text("Message priority") },
        text = {
            Column {
                Choice("Priority", priority, listOf("" to "Standard", "important" to "Important", "urgent" to "Urgent")) { priority = it }
                CheckLabel("Request acknowledgement", ack) { ack = it }
            }
        }, confirmButton = { QuietButton({ popup = "" }) { Text("Done") } })
}

internal fun tomorrowAtNine(): Calendar = Calendar.getInstance().apply {
    add(Calendar.DAY_OF_YEAR, 1)
    set(Calendar.HOUR_OF_DAY, 9)
    set(Calendar.MINUTE, 0)
    set(Calendar.SECOND, 0)
    set(Calendar.MILLISECOND, 0)
}

private fun scheduleChoices(): List<Pair<String, Long>> {
    val tomorrow = tomorrowAtNine()
    val monday = tomorrowAtNine().apply {
        add(Calendar.DAY_OF_YEAR, (Calendar.MONDAY - get(Calendar.DAY_OF_WEEK) + 7) % 7)
    }
    return listOf("In 1 hour" to (System.currentTimeMillis() + 3600000),
        "Tomorrow at 9:00" to tomorrow.timeInMillis, "Monday at 9:00" to monday.timeInMillis)
}

private fun chooseDate(context: Context, pick: (Long) -> Unit) {
    val date = Calendar.getInstance().apply { add(Calendar.HOUR_OF_DAY, 1) }
    DatePickerDialog(context, { _, year, month, day ->
        TimePickerDialog(context, { _, hour, minute ->
            date.set(year, month, day, hour, minute, 0)
            pick(date.timeInMillis)
        }, date.get(Calendar.HOUR_OF_DAY), date.get(Calendar.MINUTE), android.text.format.DateFormat.is24HourFormat(context)).show()
    }, date.get(Calendar.YEAR), date.get(Calendar.MONTH), date.get(Calendar.DAY_OF_MONTH)).show()
}
