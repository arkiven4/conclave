package dev.conclave

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.text.DateFormat
import java.util.Date
import java.util.UUID
import kotlin.math.roundToInt

class ChatFileProvider : FileProvider()

internal val Attachment.image: Boolean get() = mime.startsWith("image/") ||
    name.substringAfterLast('.').lowercase() in setOf("png", "jpg", "jpeg", "gif", "webp")
internal val textExtensions = setOf("md", "markdown", "txt", "csv", "tsv", "json", "log", "yaml", "yml", "xml")
internal fun Attachment.endpoint(ws: String) = "api/workspaces/" + enc(ws) + "/files/" + enc(path.substringAfterLast('/'))
internal data class ChatFile(val message: Message, val file: Attachment)
internal data class FileSelection(val items: List<ChatFile>, val index: Int)

internal fun selectFile(messages: List<Message>, message: Message, file: Attachment): FileSelection {
    val item = ChatFile(message, file)
    if (!file.image) return FileSelection(listOf(item), 0)
    val images = messages.filterNot { it.deleted }.flatMap { m -> m.files.filter { it.image }.map { ChatFile(m, it) } }
    val index = images.indexOfFirst { it.message.id == message.id && it.file == file }
    return if (index >= 0) FileSelection(images, index) else FileSelection(listOf(item), 0)
}

internal fun scaledBitmap(bytes: ByteArray, edge: Int): Bitmap {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    require(options.outWidth > 0 && options.outHeight > 0) { "Could not open the file." }
    options.inSampleSize = 1
    val longest = maxOf(options.outWidth, options.outHeight)
    while (longest / options.inSampleSize > edge * 2) options.inSampleSize *= 2
    options.inJustDecodeBounds = false
    return requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)) { "Could not open the file." }
}

private suspend fun openExternal(context: Context, api: Api, ws: String, file: Attachment) {
    val root = File(context.cacheDir, "chat-viewer")
    val folder = File(root, UUID.randomUUID().toString())
    val name = file.name.substringAfterLast('/').substringAfterLast('\\').take(120)
    val copy = File(folder, name.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "attachment")
    try {
        withContext(Dispatchers.IO) {
            root.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86_400_000L }
                ?.forEach { it.deleteRecursively() }
            check(folder.mkdirs()) { "Could not open the file." }
        }
        api.download(file.endpoint(ws)) { copy.outputStream() }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".files", copy)
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, file.mime.substringBefore(';').ifBlank { "*/*" })
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(intent, "Open in new tab"))
    } catch (err: Exception) {
        withContext(kotlinx.coroutines.NonCancellable + Dispatchers.IO) { folder.deleteRecursively() }
        throw err
    }
}

@Composable
internal fun ChatImage(api: Api, ws: String, file: Attachment, open: () -> Unit) {
    var bitmap by remember(ws, file) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(ws, file) {
        try {
            val bytes = api.asset(file.endpoint(ws), 8 * 1024 * 1024)
            bitmap = withContext(Dispatchers.Default) { scaledBitmap(bytes, 360) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            // The attachment can still be opened or downloaded.
        }
    }
    val image = bitmap
    if (image != null) Image(image.asImageBitmap(), file.name,
        Modifier.sizeIn(maxWidth = 360.dp, maxHeight = 260.dp).border(1.dp, Web.border, Web.panel).clickable(onClick = open))
    else TextButton(open) { Text("🖼 " + file.name) }
}

@Composable
internal fun ChatFileCard(file: Attachment, open: () -> Unit) {
    val extension = file.name.substringAfterLast('.', "file").take(4).uppercase()
    Row(Modifier.widthIn(max = 340.dp).padding(vertical = 3.dp).border(1.dp, Web.borderStrong, Web.control)
        .clickable(onClick = open).padding(start = 10.dp, end = 14.dp, top = 10.dp, bottom = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).background(Color(0xFFE8F1FB), Web.panel), contentAlignment = Alignment.Center) {
            Text(extension, color = Color(0xFF1264A3), style = webText(11, FontWeight.Bold))
        }
        Column(Modifier.widthIn(min = 158.dp)) {
            Text(file.name, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("$extension · ${((file.size + 512) / 1024).coerceAtLeast(1)} KB",
                color = Web.muted, style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
internal fun FileViewer(api: Api, nav: Nav, ws: String, selection: FileSelection, agents: List<Agent>, close: () -> Unit, download: (Attachment) -> Unit) {
    var index by remember(selection) { mutableIntStateOf(selection.index) }
    val (message, file) = selection.items[index]
    val extension = file.name.substringAfterLast('.').lowercase()
    val markdown = extension == "md" || extension == "markdown"
    var zoom by remember(index, file) { mutableStateOf(false) }
    var anchor by remember(index, file) { mutableStateOf(Offset(.5f, .5f)) }
    var source by remember(file) { mutableStateOf(false) }
    var doc by remember(file) { mutableStateOf<String?>(null) }
    var bitmap by remember(file) { mutableStateOf<Bitmap?>(null) }
    var error by remember(file) { mutableStateOf<String?>(null) }
    var opening by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    LaunchedEffect(ws, file) {
        if (file.image || extension in textExtensions) apiAttempt(nav, { error = it }) {
            val limit = if (file.image) 25 * 1024 * 1024 else 2 * 1024 * 1024
            check(file.size <= limit) { "This file is too big to show here. Download it instead." }
            val bytes = api.asset(file.endpoint(ws), limit)
            if (file.image) bitmap = withContext(Dispatchers.Default) { scaledBitmap(bytes, 1920) }
            else doc = bytes.toString(Charsets.UTF_8)
        }
    }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val focus = remember { FocusRequester() }
        LaunchedEffect(Unit) { focus.requestFocus() }
        Column(Modifier.fillMaxSize().background(if (file.image) Color(0xFF151619) else Web.surface2)
            .onPreviewKeyEvent {
                if (it.type != KeyEventType.KeyDown) false
                else when {
                    it.key == Key.Escape -> { close(); true }
                    it.key == Key.DirectionLeft && index > 0 -> { index--; true }
                    it.key == Key.DirectionRight && index < selection.items.lastIndex -> { index++; true }
                    else -> false
                }
            }.focusRequester(focus).focusable()) {
            val ink = if (file.image) Color.White else Web.text
            Row(Modifier.fillMaxWidth().background(Web.surface).padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                ChatAvatar(api, message.authorId, message.authorName, message.authorKind, agents.find { it.id == message.authorId }?.avatar.orEmpty())
                Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
                    Text(message.authorName, style = MaterialTheme.typography.titleMedium)
                    Text(DateFormat.getDateTimeInstance().format(Date(message.ts)) + " · " + file.name, color = Web.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (selection.items.size > 1) Text("${index + 1} of ${selection.items.size}")
                TextButton({ download(file) }) { Text("Download") }
                TextButton({
                    opening = true
                    scope.launch {
                        try { apiAttempt(nav, { error = it }) { openExternal(context, api, ws, file) } }
                        finally { opening = false }
                    }
                }, enabled = !opening) { Text("Open in new tab") }
                ShellIcon("Close", CLOSE_ICON, onClick = close)
            }
            error?.let { ErrorBanner(it) }
            if (file.image) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                    TextButton({ index-- }, enabled = index > 0) { Text("Previous image", color = if (index > 0) ink else Web.muted) }
                    TextButton({ anchor = Offset(.5f, .5f); zoom = !zoom }, enabled = bitmap != null) { Text(if (zoom) "Fit" else "Zoom", color = ink) }
                    TextButton({ index++ }, enabled = index < selection.items.lastIndex) {
                        Text("Next image", color = if (index < selection.items.lastIndex) ink else Web.muted)
                    }
                }
                BoxWithConstraints(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    val image = bitmap
                    if (image == null && error == null) Text("Loading…", color = ink)
                    if (image != null) {
                        val density = LocalDensity.current
                        val ratio = image.width.toFloat() / image.height
                        val natural = with(density) { image.width.toDp() }
                        val fittedWidth = minOf(natural, maxWidth, maxHeight * ratio)
                        val fittedHeight = fittedWidth / ratio
                        if (zoom) {
                            val width = maxOf(fittedWidth * 2, natural)
                            val height = width / ratio
                            val x = rememberScrollState()
                            val y = rememberScrollState()
                            val delta = with(density) {
                                Offset(width.toPx() * anchor.x - maxWidth.toPx() / 2,
                                    height.toPx() * anchor.y - maxHeight.toPx() / 2)
                            }
                            LaunchedEffect(delta) {
                                snapshotFlow { x.maxValue to y.maxValue }.collect { (maxX, maxY) ->
                                    x.scrollTo(delta.x.roundToInt().coerceIn(0, maxX))
                                    y.scrollTo(delta.y.roundToInt().coerceIn(0, maxY))
                                }
                            }
                            Box(Modifier.fillMaxSize().horizontalScroll(x).verticalScroll(y)) {
                                Image(image.asImageBitmap(), file.name, Modifier.size(width, height).clickable { zoom = false })
                            }
                        } else Image(image.asImageBitmap(), file.name, Modifier.size(fittedWidth, fittedHeight)
                            .pointerInput(file) {
                                detectTapGestures {
                                    anchor = Offset(it.x / size.width.coerceAtLeast(1), it.y / size.height.coerceAtLeast(1))
                                    zoom = true
                                }
                            })
                    }
                }
            } else {
                Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
                    if (markdown) Row {
                        FilterChip(!source, { source = false }, { Text("Preview") })
                        Spacer(Modifier.width(8.dp))
                        FilterChip(source, { source = true }, { Text("Source") })
                    }
                    val text = doc
                    when {
                        text != null && markdown && !source -> ChatBody(text, collapse = false)
                        text != null -> SelectionContainer { Text(text, fontFamily = FontFamily.Monospace) }
                        extension in textExtensions && error == null -> Text("Loading…", color = Web.muted)
                        extension !in textExtensions -> Text(file.name)
                    }
                }
            }
        }
    }
}
