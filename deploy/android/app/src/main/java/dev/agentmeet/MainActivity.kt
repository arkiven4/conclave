package dev.agentmeet

import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val api = Api(getSharedPreferences("agentmeet", Context.MODE_PRIVATE))
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(Modifier.fillMaxSize()) { App(api) }
            }
        }
    }
}

sealed interface Screen {
    data object Home : Screen
    data object Sessions : Screen
    data class Space(val ws: Workspace) : Screen
    data class MeetingRoom(val ws: Workspace, val id: String) : Screen
    data class NewMeeting(val ws: Workspace, val channel: String) : Screen
    data class Terminal(val session: SessionInfo) : Screen
}

/** A back stack of screens; the system back gesture pops it. */
class Nav(private val onSignedOut: () -> Unit) {
    val stack = mutableStateListOf<Screen>(Screen.Home)
    fun push(s: Screen) { stack.add(s) }
    fun pop() { if (stack.size > 1) stack.removeAt(stack.size - 1) }
    fun replace(s: Screen) { stack[stack.size - 1] = s }
    fun signedOut() = onSignedOut()
}

@Composable
private fun App(api: Api) {
    var loggedIn by remember { mutableStateOf(api.loggedIn) }
    if (!loggedIn) return LoginScreen(api) { loggedIn = true }
    val nav = remember { Nav { loggedIn = false } }
    val live = remember { Live() }
    var online by remember { mutableStateOf(true) }
    DisposableEffect(Unit) {
        val es = api.openEvents(object : SseListener {
            override fun onEvent(name: String, data: String) = live.accept(name, data)
            override fun onState(live: Boolean) { online = live }
            override fun onUnauthorized() { loggedIn = false }
        })
        onDispose { es.close() }
    }
    BackHandler(nav.stack.size > 1) { nav.pop() }
    Column(Modifier.fillMaxSize()) {
        if (!online) Text("Offline, reconnecting…", color = Color.Black,
            modifier = Modifier.fillMaxWidth().background(Color(0xFFFDD663)).padding(8.dp, 4.dp))
        Box(Modifier.weight(1f)) {
            when (val s = nav.stack.last()) {
                Screen.Home -> HomeScreen(api, nav, onSignOut = { loggedIn = false })
                Screen.Sessions -> SessionsScreen(api, onOpen = { nav.push(Screen.Terminal(it)) }, onBack = { nav.pop() }, onSignedOut = nav::signedOut)
                is Screen.Space -> WorkspaceScreen(api, live, s.ws, nav)
                is Screen.MeetingRoom -> MeetingScreen(api, live, s.ws, s.id, nav)
                is Screen.NewMeeting -> NewMeetingScreen(api, s.ws, s.channel, nav)
                is Screen.Terminal -> TerminalScreen(api, s.session, onBack = { nav.pop() }, onSignedOut = nav::signedOut)
            }
        }
    }
}

@Composable
private fun HomeScreen(api: Api, nav: Nav, onSignOut: () -> Unit) {
    var list by remember { mutableStateOf<List<Workspace>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        runCatching { list = Parse.workspaces(api.get("api/workspaces")) }
            .onFailure { if (it is Unauthorized) nav.signedOut() else error = it.message }
    }
    Column(Modifier.fillMaxSize()) {
        Bar("Conclave", sub = api.baseUrl, onBack = null) {
            TextButton(onClick = { nav.push(Screen.Sessions) }) { Text("Terminals") }
            TextButton(onClick = { scope.launch { api.logout(); onSignOut() } }) { Text("Sign out") }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp)) }
        if (list?.isEmpty() == true) Text("No workspaces yet. Create one in the web page (New workspace).", modifier = Modifier.padding(16.dp))
        LazyColumn {
            items(list.orEmpty(), key = { it.id }) { w ->
                Row(Modifier.fillMaxWidth().clickable { nav.push(Screen.Space(w)) }.padding(16.dp, 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Initial(w.name.ifEmpty { w.id }, authorColor("agent", w.id))
                    Spacer(Modifier.size(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(w.name.ifEmpty { w.id }, style = MaterialTheme.typography.titleMedium)
                        Text("${w.agents.size} agents" + if (w.freeMode) " · free mode" else "", style = MaterialTheme.typography.bodySmall)
                    }
                }
                HorizontalDivider()
            }
        }
    }
}

@Composable
private fun LoginScreen(api: Api, onDone: () -> Unit) {
    var url by remember { mutableStateOf(api.baseUrl.ifEmpty { "http://" }) }
    var user by remember { mutableStateOf("admin") }
    var pass by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Box(Modifier.fillMaxSize().imePadding(), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 420.dp).padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Conclave", style = MaterialTheme.typography.headlineMedium)
            Text("Sign in once. The device stays signed in for 30 days.", style = MaterialTheme.typography.bodyMedium)
            OutlinedTextField(url, { url = it }, label = { Text("Server URL") }, singleLine = true,
                placeholder = { Text("http://100.x.y.z:3000") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth())
            OutlinedTextField(user, { user = it }, label = { Text("Username") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(pass, { pass = it }, label = { Text("Password") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(
                enabled = !busy && pass.isNotEmpty(),
                onClick = {
                    busy = true
                    error = null
                    scope.launch {
                        runCatching { api.login(url, user, pass) }
                            .onSuccess { pass = ""; onDone() }
                            .onFailure { error = it.message ?: it.javaClass.simpleName }
                        busy = false
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            ) { Text(if (busy) "Signing in…" else "Sign in") }
        }
    }
}

@Composable
private fun SessionsScreen(api: Api, onOpen: (SessionInfo) -> Unit, onBack: () -> Unit, onSignedOut: () -> Unit) {
    var sessions by remember { mutableStateOf<List<SessionInfo>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    // shortcut: polls every 3 s instead of SSE (/api/events also streams every pane's output); switch to SSE when the meeting room needs push.
    LaunchedEffect(Unit) {
        while (true) {
            runCatching { api.sessions() }
                .onSuccess { sessions = it; error = null }
                .onFailure { if (it is Unauthorized) { onSignedOut(); return@LaunchedEffect } else error = it.message }
            delay(3000)
        }
    }
    Column(Modifier.fillMaxSize()) {
        Bar("Terminals", sub = "Every agent session on the server", onBack = onBack)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 16.dp)) }
        if (sessions.isEmpty() && error == null) {
            Text("No sessions. Agents start one when they work.", modifier = Modifier.padding(16.dp))
        }
        LazyColumn {
            items(sessions, key = { it.id }) { s ->
                Row(Modifier.fillMaxWidth().clickable { onOpen(s) }.padding(16.dp, 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    val dot = when {
                        s.isWorking -> Color(0xFF4CAF50)
                        s.status == "error" -> Color(0xFFF44336)
                        else -> Color(0xFF9E9E9E)
                    }
                    Box(Modifier.size(10.dp).background(dot, CircleShape))
                    Spacer(Modifier.size(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(s.name, style = MaterialTheme.typography.titleMedium)
                        Text("${s.mode} · ${if (s.isWorking) "working" else s.status} · ${s.workingDir}",
                            style = MaterialTheme.typography.bodySmall, maxLines = 1)
                    }
                }
                HorizontalDivider()
            }
        }
    }
}

@Composable
private fun TerminalScreen(api: Api, session: SessionInfo, onBack: () -> Unit, onSignedOut: () -> Unit) {
    val context = LocalContext.current
    val term = remember(session.id) { TermView(context) }
    var ctrl by remember { mutableStateOf(false) }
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
        Row(Modifier.fillMaxWidth().padding(8.dp, 4.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Text("‹ Back") }
            Text(session.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Text(state, style = MaterialTheme.typography.bodySmall)
        }
        AndroidView(factory = { term }, modifier = Modifier.weight(1f).fillMaxWidth())
        KeyRow(term, ctrl)
    }
}

/** Keys a soft keyboard lacks. Ctrl is one-shot: it applies to the next typed character. */
@Composable
private fun KeyRow(term: TermView, ctrl: Boolean) {
    Row(Modifier.fillMaxWidth().background(Color(0xFF1E1E1E)).padding(4.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
        @Composable
        fun key(label: String, active: Boolean = false, onClick: () -> Unit) {
            Text(
                label,
                fontFamily = FontFamily.Monospace,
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
