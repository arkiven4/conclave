@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package dev.conclave

import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.launch
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

@Composable
internal fun SessionsScreen(api: Api, nav: Nav) {
    val sessions = workData(nav, api, poll = 5000L) { api.sessions() }
    var view by remember { mutableStateOf<String?>(null) }
    var restart by remember { mutableStateOf(0) }
    val rows = sessions.value.orEmpty()
    val open = if (view == null) rows.firstOrNull() else rows.find { it.id == view }
    Row(Modifier.fillMaxSize()) {
        val showSidebarActions = rows.isNotEmpty() || view != null
        WorkNav("Sessions", if (showSidebarActions) "New session" else null, { view = "new" }) {
            sessions.error?.let { Meta(it, Web.sideText) }
            if (sessions.value == null && sessions.error == null) Meta("Loading…", Web.sideText)
            LazyColumn(Modifier.weight(1f)) {
                items(rows, key = { it.id }) { s ->
                    val folder = s.workingDir.trimEnd('/').substringAfterLast('/').ifEmpty { s.workingDir }
                    WorkNavItem(s.name, "${s.mode} · $folder · ${s.state}", s.id == open?.id, { view = s.id }) {
                        val color = when (s.state) { "working" -> Web.working; "stopped" -> Web.error; else -> Web.ok }
                        Box(Modifier.size(8.dp).background(color, CircleShape))
                    }
                }
            }
            if (showSidebarActions) WorkNavItem("History and resume (past sessions)", "", view == "history", { view = "history" })
        }
        Box(Modifier.weight(1f).fillMaxHeight()) {
            if (open != null) key(open.id, restart) {
                TerminalScreen(api, open, null, nav::signedOut, controls = {
                    SessionActions(api, nav, open, closed = {
                        sessions.value = sessions.value.orEmpty().filterNot { it.id == open.id }
                        view = null
                        sessions.reload()
                    }, restarted = { restart++; sessions.reload() })
                })
            } else WorkColumn {
                when (view) {
                    "new" -> NewSession(api, nav) { view = it; sessions.reload() }
                    "history" -> SessionHistory(api, nav) { view = it; sessions.reload() }
                    else -> if (sessions.value != null && sessions.error == null) {
                        WorkBox {
                            Section("No session is running")
                            Meta("Start a plain session in a folder, or give an agent a goal from Agents.")
                            Actions {
                                WorkButton("New session", true) { view = "new" }
                                WorkButton("History and resume (past sessions)") { view = "history" }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun NewSession(api: Api, nav: Nav, opened: (String) -> Unit) {
    val cases = workData(nav, api) { api.get("api/cases").rows().map { it.optString("name") } }
    val clis = installedClis(api, nav)
    var folder by remember { mutableStateOf("") }
    var cli by remember { mutableStateOf("") }
    val mode = cli.ifEmpty { clis.value.orEmpty().firstOrNull()?.first.orEmpty() }
    WorkBox {
        Section("New session")
        Meta("A plain session in a folder. Agent sessions start from Agents → Goals.")
        WorkResult(cases) {
            Choice("Folder", folder, listOf("" to "Default folder") + it.map { name -> name to name }) { folder = it }
        }
        WorkResult(clis) { Choice("Coding agent", mode, it) { cli = it } }
        WithWorkActions(nav) { state, run ->
            WorkButton(if (state.busy) "Starting…" else "Start", true, mode.isNotEmpty() && !state.busy) {
                run {
                    val body = json("mode" to mode)
                    if (folder.isNotEmpty()) body.put("caseName", folder)
                    val result = JSONObject(api.post("api/quick-start", body))
                    opened(result.str("sessionId") ?: result.getJSONObject("session").id())
                }
            }
        }
    }
}

@Composable
private fun SessionHistory(api: Api, nav: Nav, opened: (String) -> Unit) {
    val history = workData(nav, api) { JSONObject(api.get("api/history/sessions")).rows("sessions").take(30) }
    Section("History")
    WorkResult(history) { list ->
        if (list.isEmpty()) Meta("No earlier conversations.")
        list.forEach { h -> key(h.optString("sessionId")) {
            WithWorkActions(nav) { state, run ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Strong((h.str("lastPrompt") ?: h.str("firstPrompt") ?: h.optString("sessionId")).take(120))
                        Meta(listOfNotNull(h.str("workingDir"), h.str("gitBranch")).joinToString(" · "))
                        h.str("lastModified")?.let { stamp ->
                            runCatching { java.time.Instant.parse(stamp).toEpochMilli() }.getOrNull()?.let { Meta(ago(it)) }
                        }
                    }
                    WorkButton("Resume", enabled = !state.busy) {
                        run {
                            // History contains Claude transcripts and no runtime field.
                            val created = JSONObject(api.post("api/sessions", json("workingDir" to h.optString("workingDir"),
                                "mode" to "claude", "resumeSessionId" to h.optString("sessionId")))).getJSONObject("session").id()
                            api.post("api/sessions/${enc(created)}/interactive")
                            opened(created)
                        }
                    }
                }
            }
            HorizontalDivider()
        } }
    }
}

@Composable
internal fun SessionActions(api: Api, nav: Nav, session: SessionInfo, closed: () -> Unit, restarted: () -> Unit = {}) {
    val base = "api/sessions/${enc(session.id)}"
    var confirm by remember(session.id) { mutableStateOf(false) }
    WithWorkActions(nav) { state, run ->
        Actions {
            WorkButton("Interrupt", enabled = !state.busy) { run { api.post("$base/input", json("input" to "\u001b")) } }
            if (session.stopped) WorkButton("Restart", enabled = !state.busy) {
                run { api.post("$base/interactive", json("clearBreaker" to true)); restarted() }
            }
            WorkButton("Close", enabled = !state.busy) { confirm = true }
        }
        if (confirm) ConfirmWork("Close ${session.name}? Its terminal ends.", "Close", { confirm = false }) {
            run { api.delete(base); closed() }
        }
    }
}

@Composable
internal fun TerminalScreen(api: Api, session: SessionInfo, onBack: (() -> Unit)?, onSignedOut: () -> Unit,
                            controls: (@Composable () -> Unit)? = null, showHeader: Boolean = true,
                            meetingStopShare: (() -> Unit)? = null) {
    val context = LocalContext.current
    val term = remember(session.id) { TermView(context) }
    var ctrl by remember { mutableStateOf(false) }
    var takingControl by remember { mutableStateOf(false) }
    var state by remember { mutableStateOf("connecting…") }
    val scope = rememberCoroutineScope()

    DisposableEffect(session.id) {
        val main = Handler(Looper.getMainLooper())
        var ws: WebSocket? = null
        var disposed = false
        // Live output that arrives before the snapshot is applied is held, then replayed after it.
        var ready = false
        val pending = StringBuilder()
        var onDrop: (code: Int, reason: String) -> Unit = { _, _ -> }

        fun loadSnapshot() {
            ready = false
            scope.launch {
                runCatching { api.terminalSnapshot(session.id) }
                    .onSuccess { snap ->
                        term.reset()
                        term.feed(snap)
                        term.feed(pending.toString())
                        pending.clear()
                        ready = true
                    }
                    .onFailure { if (it is Unauthorized) onSignedOut() else state = "snapshot failed: ${it.message}" }
            }
        }

        fun sendResize(c: Int, r: Int) {
            if (c > 0 && r > 0) ws?.send(JSONObject().put("t", "z").put("c", c).put("r", r).put("f", false).toString())
        }

        fun connect() {
            ws = api.openTerminal(session.id, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) = main.post {
                    state = "live"
                    sendResize(term.cols, term.rows)
                    loadSnapshot()
                }.let { }

                override fun onMessage(webSocket: WebSocket, text: String) = main.post {
                    val f = JSONObject(text)
                    when (f.optString("t")) {
                        "o" -> if (ready) term.feed(f.optString("d")) else pending.append(f.optString("d"))
                        "c" -> term.reset()
                        "r" -> loadSnapshot()
                        "zc" -> term.adoptSize(f.optInt("c"), f.optInt("r"))
                    }
                }.let { }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = main.post { onDrop(code, reason) }.let { }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = main.post {
                    if (response?.code == 401) onSignedOut() else onDrop(-1, t.message ?: "network error")
                }.let { }
            })
        }

        // Reconnect after drops; 4003/4004 (forbidden / session gone) and a superseded socket stay closed.
        onDrop = { code, reason ->
            if (!disposed) {
                when (code) {
                    4003, 4004 -> state = "closed: $reason"
                    4010 -> state = "opened elsewhere"
                    else -> {
                        state = "reconnecting…"
                        main.postDelayed({ if (!disposed) connect() }, 2000)
                    }
                }
            }
        }

        term.send = { data -> ws?.send(JSONObject().put("t", "i").put("d", data).toString()) }
        term.onResize = { c, r -> sendResize(c, r) }
        term.onCtrlChange = { ctrl = it }
        connect()

        onDispose {
            disposed = true
            main.removeCallbacksAndMessages(null)
            ws?.close(1000, null)
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        if (showHeader) {
            Row(Modifier.fillMaxWidth().padding(8.dp, 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onBack != null) QuietButton(onClick = onBack) { Text("‹ Back") }
                Column(Modifier.weight(1f)) {
                    Section(session.name)
                    Meta("${session.mode} · ${session.workingDir} · ${session.state}")
                    if (state != "live") Meta(state)
                }
                controls?.let { Column { it() } }
            }
        } else if (state != "live") Meta(state)
        AndroidView(factory = { term }, modifier = Modifier.weight(1f).fillMaxWidth())
        if (meetingStopShare == null) KeyRow(term, ctrl) else {
            Row(Modifier.fillMaxWidth().padding(6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                PrimaryButton({ takingControl = true; term.showKeyboard() }) { Text("Take control") }
                OutlineButton(meetingStopShare) { Text("Stop sharing") }
            }
            if (takingControl) KeyRow(term, ctrl)
        }
    }
}

/** Keys a soft keyboard lacks. Ctrl is one-shot: it applies to the next typed character. */
@Composable
private fun KeyRow(term: TermView, ctrl: Boolean) {
    FlowRow(Modifier.fillMaxWidth().background(Color(0xFF1E1E1E)).padding(4.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
        @Composable
        fun key(label: String, active: Boolean = false, onClick: () -> Unit) {
            Text(
                label,
                fontFamily = Web.mono,
                fontSize = 16.sp,
                color = if (active) Color.Black else Color.White,
                modifier = Modifier
                    .background(if (active) Color(0xFF8AB4F8) else Color.Transparent)
                    .clickable(onClick = onClick)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            )
        }
        key("Esc") { term.sendKey(KeyEvent.KEYCODE_ESCAPE) }
        key("Tab") { term.sendKey(KeyEvent.KEYCODE_TAB) }
        key("Ctrl", active = ctrl) { term.ctrlArmed = !term.ctrlArmed }
        key("^C") { term.send("\u0003") }
        key("←") { term.sendKey(KeyEvent.KEYCODE_DPAD_LEFT) }
        key("↑") { term.sendKey(KeyEvent.KEYCODE_DPAD_UP) }
        key("↓") { term.sendKey(KeyEvent.KEYCODE_DPAD_DOWN) }
        key("→") { term.sendKey(KeyEvent.KEYCODE_DPAD_RIGHT) }
        key("⌨") { term.showKeyboard() }
    }
}
