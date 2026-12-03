package dev.conclave

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

internal fun copyText(context: Context, text: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Conclave", text))
}

internal fun webUrl(url: String): String? = runCatching {
    val uri = URI(url)
    url.takeIf { uri.scheme?.lowercase() in setOf("http", "https") && !uri.host.isNullOrEmpty() && uri.userInfo == null }
}.getOrNull()

internal fun openWebUrl(handler: UriHandler, url: String) {
    webUrl(url)?.let { runCatching { handler.openUri(it) } }
}

internal data class ChatBlock(val kind: String, val text: String, val label: String = "")
private val fence = Regex("""^\s*\x60{3}\s*([\w+#.-]*)""")
private val heading = Regex("""^#{1,6}\s+(.*?)\s*#*\s*$""")
private val quote = Regex("""^\s*>\s?""")
private val listItem = Regex("""^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$""")
private val rule = Regex("""^\s*([-*_])(\s*\1){2,}\s*$""")

internal fun chatBlocks(text: String): List<ChatBlock> = buildList {
    val lines = text.replace("\r\n", "\n").replace('\r', '\n').split('\n')
    val paragraph = mutableListOf<String>()
    fun flush() {
        if (paragraph.isNotEmpty()) add(ChatBlock("text", paragraph.joinToString("\n")))
        paragraph.clear()
    }
    var i = 0
    while (i < lines.size) {
        val line = lines[i++]
        val code = fence.find(line)
        val title = heading.matchEntire(line)
        val item = listItem.matchEntire(line)
        when {
            code != null -> {
                flush()
                val body = mutableListOf<String>()
                while (i < lines.size && !fence.containsMatchIn(lines[i])) body.add(lines[i++])
                if (i < lines.size) i++
                add(ChatBlock("code", body.joinToString("\n"), code.groupValues[1].lowercase()))
            }
            title != null -> { flush(); add(ChatBlock("heading", title.groupValues[1])) }
            rule.matches(line) -> { flush(); add(ChatBlock("rule", "")) }
            quote.containsMatchIn(line) -> {
                flush()
                val body = mutableListOf(line.replaceFirst(quote, ""))
                while (i < lines.size && quote.containsMatchIn(lines[i])) body.add(lines[i++].replaceFirst(quote, ""))
                add(ChatBlock("quote", body.joinToString("\n")))
            }
            item != null -> {
                flush()
                val number = item.groupValues[2]
                add(ChatBlock("list", item.groupValues[3], if (number.isEmpty()) "•" else "$number."))
            }
            line.isBlank() -> flush()
            else -> paragraph.add(line.trimEnd())
        }
    }
    flush()
}

internal val LocalChatLink = staticCompositionLocalOf<(String) -> Boolean> { { false } }

private val inlineMarks = Regex("""(\x60[^\x60\n]+\x60)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(~~[^~\n]+~~)|(\*[^*\n]+\*)|(_[^_\n]+_)|\[([^\]\n]+)]\((https?://[^\s)]+)\)|(https?://[^\s<>()]+)|(?<![\w~])(~[a-z0-9][a-z0-9-]{0,39})""")

@Composable
internal fun ChatInline(text: String, modifier: Modifier = Modifier) {
    val uri = LocalUriHandler.current
    val chatLink = LocalChatLink.current
    val openLink by rememberUpdatedState(chatLink)
    val codeBackground = Web.surface2
    val display = remember(text, uri, codeBackground) {
        buildAnnotatedString {
            var offset = 0
            for (m in inlineMarks.findAll(text)) {
                append(text.substring(offset, m.range.first))
                val mark = m.value
                val labeled = m.groupValues[7]
                val url = m.groupValues[8].ifEmpty { m.groupValues[9].trimEnd('.', ',', ':', ';', '!', '?') }
                val safe = webUrl(url)
                when {
                    m.groupValues[10].isNotEmpty() -> {
                        withLink(LinkAnnotation.Clickable(mark, TextLinkStyles(style = SpanStyle(color = Web.accent)), {
                            openLink(mark)
                        })) { append(mark) }
                    }
                    safe != null -> {
                        withLink(LinkAnnotation.Url(safe, TextLinkStyles(style = SpanStyle(color = Web.accent,
                            textDecoration = TextDecoration.Underline)), { if (!openLink(safe)) openWebUrl(uri, safe) })) {
                            append(labeled.ifEmpty { safe })
                        }
                        if (labeled.isEmpty()) append(mark.removePrefix(url))
                    }
                    m.groupValues[1].isNotEmpty() -> withStyle(SpanStyle(fontFamily = Web.mono, background = codeBackground)) {
                        append(mark.drop(1).dropLast(1))
                    }
                    m.groupValues[2].isNotEmpty() || m.groupValues[3].isNotEmpty() ->
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(mark.drop(2).dropLast(2)) }
                    m.groupValues[4].isNotEmpty() -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                        append(mark.drop(2).dropLast(2))
                    }
                    m.groupValues[5].isNotEmpty() || m.groupValues[6].isNotEmpty() ->
                        withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(mark.drop(1).dropLast(1)) }
                    else -> append(mark)
                }
                offset = m.range.last + 1
            }
            append(text.substring(offset))
        }
    }
    Text(display, modifier)
}

@Composable
internal fun ChatBody(text: String, collapse: Boolean = true, depth: Int = 0) {
    val context = LocalContext.current
    var expanded by remember(text) { mutableStateOf(false) }
    val blocks = remember(text) { chatBlocks(text) }
    val long = collapse && (text.length > 1800 || text.count { it == '\n' } > 24)
    val visible = if (long && !expanded) blocks.take(8) else blocks
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                visible.forEach { block ->
                    val content = if (long && !expanded) block.text.lineSequence().take(18).joinToString("\n").take(1000) else block.text
                    when (block.kind) {
                        "code" -> Column(Modifier.fillMaxWidth().padding(vertical = 2.dp).clip(Web.row)
                            .border(Web.stroke, Web.border, Web.row).background(Web.surface2)) {
                            var copied by remember(block) { mutableStateOf(false) }
                            LaunchedEffect(copied) { if (copied) { delay(1500); copied = false } }
                            Row(Modifier.fillMaxWidth().heightIn(min = 22.dp).background(Color(0xFFF4F5F7))
                                .padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(block.label.ifEmpty { "code" }, Modifier.weight(1f),
                                    color = Color(0xFF475569), style = MaterialTheme.typography.labelMedium)
                                Text(if (copied) "Copied" else "Copy",
                                    Modifier.semantics { contentDescription = "Copy code" }
                                        .clickable(role = androidx.compose.ui.semantics.Role.Button) {
                                            copyText(context, block.text)
                                            copied = true
                                        }.padding(vertical = 2.dp),
                                    color = Web.accent, style = webText(12, FontWeight.Bold))
                            }
                            HorizontalDivider(color = Web.border)
                            Text(content, Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 10.dp),
                                style = webText(13, line = 22), fontFamily = Web.mono)
                        }
                        "heading" -> ProvideTextStyle(MaterialTheme.typography.titleMedium) { ChatInline(content) }
                        "rule" -> HorizontalDivider(color = Web.border)
                        "list" -> Row(Modifier.padding(start = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(block.label)
                            ChatInline(content)
                        }
                        "quote" -> Row(Modifier.height(IntrinsicSize.Min)) {
                            Box(Modifier.width(3.dp).fillMaxHeight().background(Web.border))
                            Column(Modifier.padding(start = 10.dp)) {
                                if (depth < 4) ChatBody(content, collapse = false, depth = depth + 1) else Text(content)
                            }
                        }
                        else -> ChatInline(content)
                    }
                }
            }
        }
        if (long) QuietButton({ expanded = !expanded }) { Text(if (expanded) "Show less" else "Show more") }
    }
}

private val inlineCode = Regex("""\x60[^\x60\n]*\x60""")
private val previewUrl = Regex("""https?://[^\s<>()]+""")

internal fun firstPreviewLink(text: String): String? = chatBlocks(text).asSequence()
    .filter { it.kind != "code" }
    .flatMap { previewUrl.findAll(inlineCode.replace(it.text, " ")) }
    .map { it.value.trimEnd('.', ',', ';', ':', '!', '?', '\'', '"') }
    .firstOrNull { it.length <= 2000 && webUrl(it) != null }

@Composable
internal fun ChatLinkPreview(api: Api, text: String) {
    val enabled = remember(api, api.appearanceRevision) { api.deviceText("linkPreviews") != "0" }
    if (!enabled) return
    val url = remember(text) { firstPreviewLink(text) } ?: return
    var preview by remember(api, url) { mutableStateOf<JSONObject?>(null) }
    val uri = LocalUriHandler.current
    LaunchedEffect(api, url) {
        try {
            val raw = api.linkPreviews.get(url) ?: api.get("api/link-preview?url=${enc(url)}")
                .also { api.linkPreviews.put(url, it) }
            if (raw != "null") preview = JSONObject(raw)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The message link stays usable when its preview fails.
        }
    }
    val value = preview ?: return
    val target = value.str("url")?.let(::webUrl) ?: return
    Column(Modifier.padding(top = 6.dp, bottom = 2.dp).widthIn(max = 520.dp)
        .background(Web.surface2, Web.row).border(1.dp, Web.border, Web.row)
        .clickable { openWebUrl(uri, target) }.padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp)) {
        value.str("site")?.let { Meta(it) }
        value.str("title")?.let { Text(it, color = Web.accent, fontWeight = FontWeight.SemiBold) }
        value.str("description")?.let {
            Text(it, color = Web.muted, style = MaterialTheme.typography.bodySmall, maxLines = 2,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
        }
    }
}
