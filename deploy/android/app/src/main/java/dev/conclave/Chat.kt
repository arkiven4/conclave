package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
import kotlinx.coroutines.launch

fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

@Composable
internal fun ResizeHandle(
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

fun modeLabel(mode: String) = MEETING_MODES.firstOrNull { it.first == mode }?.second ?: mode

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
