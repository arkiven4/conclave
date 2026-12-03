@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal fun JSONObject?.rows(key: String) = this?.optJSONArray(key).objects { it }
internal fun String.rows() = JSONArray(this).objects { it }
internal fun JSONObject.id() = getString("id")

internal fun ago(at: Long): String {
    val seconds = ((System.currentTimeMillis() - at) / 1000).coerceAtLeast(0)
    return when {
        seconds < 60 -> "${seconds}s ago"
        seconds < 3600 -> "${seconds / 60}m ago"
        seconds < 86400 -> "${seconds / 3600}h ago"
        else -> "${seconds / 86400}d ago"
    }
}

internal fun dateTime(at: Long): String =
    java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.SHORT, java.text.DateFormat.SHORT).format(java.util.Date(at))

internal class WorkData<T> {
    var value by mutableStateOf<T?>(null)
    var error by mutableStateOf<String?>(null)
    internal var revision by mutableIntStateOf(0)
    fun reload() { revision++ }
}

@Composable
internal fun <T> workData(nav: Nav, vararg keys: Any?, poll: Long = 0L, load: suspend () -> T): WorkData<T> {
    val data = remember(*keys) { WorkData<T>() }
    val latest by rememberUpdatedState(load)
    LaunchedEffect(data, data.revision, poll) {
        do {
            val loaded = apiAttempt(nav, { data.error = it }) { latest() }
            if (loaded != null) {
                data.value = loaded
                data.error = null
            }
            if (poll > 0) delay(poll)
        } while (poll > 0)
    }
    return data
}

@Composable
internal fun <T> WorkResult(data: WorkData<T>, content: @Composable (T) -> Unit) {
    data.error?.let { ErrorBanner(it) }
    val value = data.value
    if (value != null) content(value)
    else if (data.error == null) Meta("Loading…")
}

internal class WorkActions {
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var status by mutableStateOf<String?>(null)
}

@Composable
internal fun WithWorkActions(nav: Nav, showFeedback: Boolean = true, body: @Composable (WorkActions, (suspend () -> Unit) -> Unit) -> Unit) {
    val scope = rememberCoroutineScope()
    val state = remember { WorkActions() }
    body(state) { action ->
        if (!state.busy) {
            state.error = null
            state.status = null
            state.busy = true
            scope.launch {
                try { apiAttempt(nav, { state.error = it }, action) }
                finally { state.busy = false }
            }
        }
    }
    if (showFeedback) WorkFeedback(state)
}

@Composable
internal fun WorkFeedback(state: WorkActions) {
    state.error?.let { message ->
        Box(Modifier.semantics { liveRegion = LiveRegionMode.Assertive }) { ErrorBanner(message) }
    }
    state.status?.let { message ->
        Box(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) { Meta(message) }
    }
}

@Composable internal fun Head(text: String) { Text(text, style = MaterialTheme.typography.headlineMedium) }
@Composable internal fun Section(text: String) { Text(text, style = MaterialTheme.typography.titleLarge) }
@Composable internal fun Meta(text: String, color: Color = Web.muted) { Text(text, color = color, style = MaterialTheme.typography.bodySmall) }
@Composable internal fun Strong(text: String) { Text(text, fontWeight = FontWeight.SemiBold) }

@Composable
internal fun WorkColumn(modifier: Modifier = Modifier.fillMaxSize(), content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.verticalScroll(rememberScrollState()).padding(horizontal = 32.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp), content = content)
}

@Composable
internal fun WorkPage(content: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        WorkColumn(Modifier.widthIn(max = 1100.dp).fillMaxSize(), content)
    }
}

@Composable
internal fun WorkBox(modifier: Modifier = Modifier.fillMaxWidth(), content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.background(Web.surface, Web.panel).border(Web.stroke, Web.border, Web.panel).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
}

@Composable
internal fun Actions(content: @Composable FlowRowScope.() -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.Center, content = content)
}

@Composable
internal fun WorkButton(label: String, primary: Boolean = false, enabled: Boolean = true, click: () -> Unit) {
    if (primary) PrimaryButton(click, enabled = enabled) { Text(label) }
    else OutlineButton(click, enabled = enabled) { Text(label) }
}

@Composable
internal fun GlyphButton(glyph: String, label: String, enabled: Boolean = true, active: Boolean = false,
                         primary: Boolean = false, color: Color = Web.text, click: () -> Unit) {
    val modifier = Modifier.width(if (primary) 32.dp else 34.dp).semantics { contentDescription = label }
    val fill = when {
        primary && enabled -> Web.accent
        primary -> Web.surface2
        active -> Web.surface2
        else -> Color.Transparent
    }
    WebButton(click, modifier, enabled, if (primary && enabled) Web.accentInk else color, fill, Color.Transparent,
        if (primary) Web.rowHeight else 34.dp, PaddingValues(0.dp)) {
        Text(glyph, Modifier.clearAndSetSemantics {})
    }
}

@Composable
internal fun WorkField(label: String, value: String, lines: Int = 1, hint: String = "", enabled: Boolean = true,
                       change: (String) -> Unit) {
    WebField(value, change, enabled = enabled, label = label, singleLine = lines == 1,
        placeholder = if (hint.isEmpty()) null else ({ Text(hint) }),
        minLines = lines, maxLines = if (lines == 1) 1 else lines + 4,
        modifier = Modifier.fillMaxWidth())
}

@Composable
internal fun WorkTabs(
    labels: List<String>, selected: String, style: TextStyle = MaterialTheme.typography.titleMedium,
    pick: (String) -> Unit,
) {
    Column {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            labels.forEach { label ->
                val on = label == selected
                Box(Modifier.heightIn(min = Web.smallButtonHeight).selectable(on, role = Role.Tab) { pick(label) },
                    contentAlignment = Alignment.Center) {
                    Text(label, Modifier.padding(horizontal = 12.dp), color = if (on) Web.accent else Web.muted, style = style)
                    if (on) Box(Modifier.matchParentSize(), contentAlignment = Alignment.BottomCenter) {
                        Spacer(Modifier.fillMaxWidth().height(2.dp).background(Web.accent))
                    }
                }
            }
        }
        HorizontalDivider(color = Web.border)
    }
}

@Composable
internal fun WorkNav(title: String, action: String?, add: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.width(280.dp).fillMaxHeight().background(Web.side).padding(top = 16.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), color = Color.White, style = MaterialTheme.typography.titleLarge)
            if (action != null) WorkButton(action, primary = true, click = add)
        }
        content()
    }
}

@Composable
internal fun WorkNavItem(name: String, sub: String, selected: Boolean, click: () -> Unit, icon: @Composable (() -> Unit)? = null) {
    Box(Modifier.fillMaxWidth().background(if (selected) Color.White.copy(alpha = .08f) else Color.Transparent)
        .clickable(onClick = click)) {
        Row(Modifier.heightIn(min = Web.buttonHeight).padding(start = 20.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            icon?.invoke()
            Column(Modifier.weight(1f)) {
                Text(name, color = Color.White, style = MaterialTheme.typography.labelLarge,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (sub.isNotEmpty()) Text(sub, color = if (selected) Color.White else Web.sideText,
                    style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (selected) Box(Modifier.matchParentSize(), contentAlignment = Alignment.CenterStart) {
            Spacer(Modifier.width(4.dp).fillMaxHeight().background(Web.brand))
        }
    }
}

@Composable
internal fun Facts(vararg rows: Pair<String, String>) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        rows.forEach { (name, value) ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(name, Modifier.width(104.dp), color = Web.muted)
                Text(value.ifEmpty { "—" }, Modifier.weight(1f))
            }
        }
    }
}

@Composable
internal fun Excerpt(label: String, value: String) {
    var open by remember { mutableStateOf(false) }
    QuietButton({ open = !open }) { Text(label) }
    if (open) PlainExcerpt(value)
}

@Composable
internal fun PlainExcerpt(value: String) {
    androidx.compose.foundation.text.selection.SelectionContainer {
        Text(value, Modifier.fillMaxWidth().background(Web.surface2, Web.control).padding(10.dp), fontFamily = Web.mono)
    }
}

@Composable
internal fun ConfirmWork(prompt: String, action: String, close: () -> Unit, confirm: () -> Unit) {
    AlertDialog(onDismissRequest = close, text = { Text(prompt) },
        confirmButton = { QuietButton({ close(); confirm() }) { Text(action) } },
        dismissButton = { QuietButton(close) { Text("Cancel") } })
}

@Composable
internal fun installedClis(api: Api, nav: Nav) = workData(nav, api) {
    api.get("api/clis").rows().filter { it.optString("kind") == "agent" && it.optBoolean("installed") }
        .map { it.id() to it.optString("name", it.optString("label", it.id())) }
}

internal suspend fun Api.openSession(id: String, nav: Nav) {
    val session = sessions().find { it.id == id } ?: error("Session not found.")
    nav.push(Screen.Terminal(session))
}
