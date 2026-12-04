package dev.conclave

import android.view.KeyEvent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.coerceIn
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.Job
import org.json.JSONArray
import org.json.JSONObject

private enum class Connection(val label: String) { Connecting("Connecting"), Connected("Connected"), Reconnecting("Reconnecting") }

internal const val CLOSE_ICON = "M6 6l12 12M18 6L6 18"
private const val HELP_ICON = "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"
private const val MENU_ICON = "M3 6h18M3 12h18M3 18h18"
private const val SEARCH_ICON = "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.3-4.3"
private const val ADD_ICON = "M5 12h14M12 5v14"

@Composable
internal fun WebIcon(path: String, color: Color, modifier: Modifier = Modifier.size(20.dp)) {
    val outline = remember(path) { PathParser().parsePathString(path).toPath() }
    Canvas(modifier) {
        scale(size.width / 24f, size.height / 24f, pivot = androidx.compose.ui.geometry.Offset.Zero) {
            drawPath(outline, color, style = Stroke(1.8f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

@Composable
internal fun Brand(header: Boolean = false, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Image(painterResource(R.drawable.conclave_logo), null, Modifier.size(if (header) 22.dp else 32.dp))
        Spacer(Modifier.width(if (header) 8.dp else 10.dp))
        Text(
            buildAnnotatedString {
                append("Con")
                withStyle(SpanStyle(color = if (header) Web.brand else Web.brandInk)) { append("clave") }
            },
            color = if (header) Color.White else Web.text,
            style = if (header) webText(16, FontWeight.Bold) else webText(28, FontWeight.SemiBold),
        )
    }
}

@Composable
internal fun Shell(
    api: Api,
    account: Account,
    nav: Nav,
    ready: Boolean,
    installKeys: (((KeyEvent) -> Boolean)?) -> Unit,
    focused: Boolean,
    destination: ChatDestination?,
    consumeDestination: () -> Unit,
    content: @Composable (Live, List<Workspace>?, String?, Boolean, Map<String, Int>, () -> Unit) -> Unit,
) {
    val live = remember { Live() }
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current
    var connection by remember { mutableStateOf(Connection.Connecting) }
    var workspaces by remember { mutableStateOf<List<Workspace>?>(null) }
    var revision by remember { mutableStateOf(0) }
    var marks by remember { mutableStateOf(JSONObject()) }
    val timestamps = remember { androidx.compose.runtime.mutableStateMapOf<String, Map<String, Long>>() }
    var loadError by remember { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var prefs by remember { mutableStateOf<JSONObject?>(null) }
    var savedOrder by remember { mutableStateOf<List<String>?>(null) }
    var ordering by remember { mutableStateOf(false) }
    var announcement by remember { mutableStateOf<JSONObject?>(null) }
    var dismissed by remember { mutableStateOf(api.dismissedAnnouncement()) }
    var shortcuts by remember { mutableStateOf(false) }
    var signingOut by remember { mutableStateOf(false) }
    var mentions by remember { mutableStateOf(JSONObject()) }
    val globalBadges = remember { mutableStateMapOf<Destination, Int>() }

    DisposableEffect(Unit) {
        val events = api.openEvents(object : SseListener {
            override fun onEvent(name: String, data: String) = live.accept(name, data)
            override fun onState(liveNow: Boolean) {
                connection = if (liveNow) Connection.Connected else Connection.Reconnecting
                if (liveNow) live.connected()
            }
            override fun onUnauthorized() = nav.signedOut()
        })
        onDispose { events.close() }
    }
    LaunchedEffect(connection, api.announcementRevision) {
        if (connection == Connection.Reconnecting) return@LaunchedEffect
        runCatching { api.get("api/announcement").takeUnless { it == "null" }?.let(::JSONObject) }
            .onSuccess { announcement = it }
            .onFailure { if (it is Unauthorized) nav.signedOut() }
    }
    LaunchedEffect(ready, connection, revision) {
        if (connection == Connection.Reconnecting) return@LaunchedEffect
        runCatching { JSONObject(api.get("api/me/prefs")) }.onSuccess { prefs = it }.onFailure { if (it is Unauthorized) nav.signedOut() }
        if (ready) runCatching { Parse.workspaces(api.get("api/workspaces")) }
            .onSuccess { workspaces = it; loadError = null }
            .onFailure { if (it is Unauthorized) nav.signedOut() else loadError = it.message }
    }

    LaunchedEffect(workspaces, connection, ready) {
        if (!ready || connection == Connection.Reconnecting) return@LaunchedEffect
        apiAttempt(nav, {}) { JSONObject(api.get("api/reads")) }?.let { marks = it }
        workspaces.orEmpty().forEach { ws ->
            launch {
                apiAttempt(nav, {}) {
                    val times = JSONObject(api.get("api/workspaces/${enc(ws.id)}/channels")).optJSONObject("lastTs")
                    if (times != null && timestamps[ws.id] == null) {
                        timestamps[ws.id] = times.keys().asSequence().associateWith { times.optLong(it) }
                    } else if (times != null) {
                        val current = timestamps[ws.id].orEmpty()
                        timestamps[ws.id] = times.keys().asSequence().associateWith { maxOf(times.optLong(it), current[it] ?: 0L) }
                    }
                }
            }
        }
    }
    suspend fun loadMentions() {
        apiAttempt(nav, {}) { JSONObject(api.get("api/mentions")) }?.let { mentions = it }
    }
    suspend fun loadTaskBadge() {
        apiAttempt(nav, {}) { JSONArray(api.get("api/tasks")).objects { it }.count { it.optString("state") == "failed" } }
            ?.let { globalBadges[Destination.Tasks] = it }
    }
    LaunchedEffect(ready, live.generation, api.notifyRevision) {
        if (ready) loadMentions()
    }
    LaunchedEffect(ready, live.generation) {
        if (!ready) return@LaunchedEffect
        launch { OtaUpdater.check(api, context, silent = true) }
        launch { loadTaskBadge() }
        launch {
            val agents = apiAttempt(nav, {}) { Parse.agents(api.get("api/agents")) }.orEmpty()
            val waiting = mutableSetOf<String>()
            agents.forEach { agent ->
                apiAttempt(nav, {}) { JSONArray(api.get("api/agents/" + enc(agent.id) + "/skills")).objects { it } }
                    .orEmpty().filter { it.optString("status") == "draft" }.forEach { waiting.add(it.optString("name")) }
            }
            globalBadges[Destination.Skills] = waiting.size
        }
        while (true) {
            val approvals = apiAttempt(nav, {}) {
                JSONObject(api.get("api/approvals")).optJSONArray("approvals").objects { it }.count { it.optString("kind") != "idle" }
            } ?: 0
            val due = apiAttempt(nav, {}) {
                val now = System.currentTimeMillis()
                JSONArray(api.get("api/me/reminders")).objects { it }.count { it.optLong("due") <= now }
            } ?: 0
            globalBadges[Destination.Activity] = approvals + due
            delay(10_000)
        }
    }
    LaunchedEffect(destination, workspaces, ready) {
        val target = destination ?: return@LaunchedEffect
        val spaces = workspaces ?: return@LaunchedEffect
        if (ready && target.server == api.baseUrl && target.user == account.username) {
            spaces.find { it.id == target.workspace }?.let {
                nav.push(Screen.Space(it, target.channel, target.message, target.thread))
            }
        }
        consumeDestination()
    }
    val totalMentions = mentions.keys().asSequence().sumOf { mentions.optInt(it) }
    if (ready) ObserveChatNotifications(api, account, nav, live, focused, totalMentions)

    LaunchedEffect(live, ready) {
        if (!ready) return@LaunchedEffect
        var mentionTimer: Job? = null
        var taskTimer: Job? = null
        live.events.collect { (name, event) ->
            if (name == "chat:message" || name == "chat:read") {
                mentionTimer?.cancel()
                mentionTimer = launch { delay(1500); loadMentions() }
            }
            if (name == "agent:task") {
                taskTimer?.cancel()
                taskTimer = launch { delay(250); loadTaskBadge() }
            }
            if (name == "android:update") {
                OtaUpdater.onServerUpdate(context, event)
            }
            val ws = event.optString("workspace")
            if (name == "chat:read" && event.optString("user") == account.username) {
                val next = JSONObject(marks.toString())
                val wsMarks = next.optJSONObject(ws) ?: JSONObject().also { next.put(ws, it) }
                wsMarks.put(event.optString("channel"), event.optLong("ts"))
                marks = next
            }
            if (name == "chat:message") {
                val m = event.optJSONObject("message") ?: return@collect
                if (!m.isNull("thread")) return@collect
                val ch = m.optString("channel")
                val last = timestamps[ws].orEmpty()
                if (m.optLong("ts") > (last[ch] ?: 0L)) timestamps[ws] = last + (ch to m.optLong("ts"))
            }
        }
    }
    val unread = workspaces.orEmpty().associate { ws ->
        val read = marks.optJSONObject(ws.id)
        ws.id to timestamps[ws.id].orEmpty().count { (ch, ts) -> ts > (read?.optLong(ch) ?: 0L) }
    }

    val teamOrder = savedOrder ?: prefs?.optJSONArray("teamOrder")?.let { a -> List(a.length()) { a.getString(it) } }.orEmpty()
    val ranks = teamOrder.withIndex().associate { (index, id) -> id to index }
    val shown = workspaces.orEmpty().sortedBy { ranks[it.id] ?: Int.MAX_VALUE }
    val screen = nav.current
    val workspace = when (screen) {
        is Screen.Space -> screen.ws
        is Screen.WorkspaceSettings -> screen.ws
        is Screen.MeetingRoom -> screen.ws
        is Screen.NewMeeting -> screen.ws
        else -> null
    }
    val handleKey by rememberUpdatedState<(KeyEvent) -> Boolean> { event ->
        val key = event.keyCode
        val direction = if (key == KeyEvent.KEYCODE_DPAD_UP) -1 else if (key == KeyEvent.KEYCODE_DPAD_DOWN) 1 else 0
        when {
            key == KeyEvent.KEYCODE_SLASH && (event.isCtrlPressed || event.isMetaPressed) -> {
                if (event.repeatCount == 0) shortcuts = !shortcuts
                true
            }
            shortcuts -> false
            ready && event.isCtrlPressed && event.isAltPressed && direction != 0 && shown.isNotEmpty() -> {
                val index = shown.indexOfFirst { it.id == workspace?.id }
                val next = if (index < 0) if (direction < 0) shown.lastIndex else 0
                    else Math.floorMod(index + direction, shown.size)
                if (shown[next].id != workspace?.id) nav.push(Screen.Space(shown[next]))
                true
            }
            ready && (screen is Screen.Space || screen is Screen.WorkspaceSettings || screen is Screen.MeetingRoom) -> nav.workspaceKeys?.invoke(event) == true
            else -> false
        }
    }
    DisposableEffect(Unit) {
        installKeys { handleKey(it) }
        onDispose { installKeys(null) }
    }

    fun reorder(index: Int, to: Int) {
        if (ordering) return
        val newOrder = shown.map { it.id }.toMutableList()
        newOrder.add(to, newOrder.removeAt(index))
        ordering = true
        scope.launch {
            runCatching { api.put("api/me/team-order", JSONObject().put("order", JSONArray(newOrder))) }
                .onSuccess { savedOrder = newOrder }
                .onFailure { if (it is Unauthorized) nav.signedOut() else actionError = it.message }
            ordering = false
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val desktop = maxWidth >= Web.desktop
        val chatHeader = screen is Screen.Space || screen is Screen.WorkspaceSettings
        Column(Modifier.fillMaxSize()) {
            GlobalHeader(
                api, nav, account, connection, prefs?.optJSONObject("status"),
                showMenu = ready && !desktop,
                search = workspace?.name?.takeIf { ready && chatHeader },
                mentions = if (chatHeader && workspace != null) mentions.optInt(workspace.id) else totalMentions,
                onSearch = { nav.workspaceAction?.invoke("Search") },
                onJump = { nav.workspaceAction?.invoke("Jump to") },
                onMentions = { nav.workspaceAction?.invoke("Recent mentions") },
                onSaved = { nav.workspaceAction?.invoke("Saved") },
                onHome = { if (ready) nav.push(Screen.Home) },
                onDestination = { nav.push(Screen.Global(it)) },
                onShortcuts = { shortcuts = true },
                onSupport = { if (ready) nav.push(Screen.Support) },
                onStatus = { status -> prefs = JSONObject(prefs?.toString() ?: "{}").put("status", status) },
                onError = { actionError = it },
                onLogout = {
                    if (!signingOut) {
                        signingOut = true
                        scope.launch { api.logout(); nav.signedOut() }
                    }
                },
            )
            val banner = announcement
            val at = banner?.optString("at").orEmpty()
            if (banner != null && at != dismissed) {
                Row(
                    Modifier.fillMaxWidth().background(Color(0xFF1C58D9)).padding(start = 16.dp, end = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(banner.optString("text"), Modifier.weight(1f), color = Color.White,
                        style = MaterialTheme.typography.labelLarge)
                    ShellIcon("Close the announcement", CLOSE_ICON, Color.White) {
                        dismissed = at
                        api.dismissAnnouncement(at)
                    }
                }
            }
            OtaUpdateBanner(api, context, scope)
            actionError?.let { message ->
                AlertDialog(onDismissRequest = { actionError = null }, text = { Text(message) },
                    confirmButton = { QuietButton({ actionError = null }) { Text("Close") } })
            }
            Row(Modifier.weight(1f)) {
                if (ready && desktop) WorkspaceRail(
                    api, connection, shown, unread, mentions, globalBadges, workspace?.id, screen, prefs != null && !ordering,
                    nav, ::reorder, { actionError = it },
                )
                Box(Modifier.weight(1f).fillMaxHeight()) { content(live, workspaces, loadError, desktop, unread) { revision++ } }
            }
        }
    }
    if (shortcuts) ShortcutsDialog { shortcuts = false }
}

@Composable
private fun GlobalHeader(
    api: Api,
    nav: Nav,
    account: Account,
    live: Connection,
    status: JSONObject?,
    showMenu: Boolean,
    search: String?,
    mentions: Int,
    onSearch: () -> Unit,
    onJump: () -> Unit,
    onMentions: () -> Unit,
    onSaved: () -> Unit,
    onHome: () -> Unit,
    onDestination: (Destination) -> Unit,
    onShortcuts: () -> Unit,
    onSupport: () -> Unit,
    onStatus: (JSONObject) -> Unit,
    onError: (String) -> Unit,
    onLogout: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    var help by remember { mutableStateOf(false) }
    val fixedSearch = search != null && !showMenu
    val searchWidth = (LocalConfiguration.current.screenWidthDp.dp - 400.dp).coerceIn(200.dp, 560.dp)
    Row(
        Modifier.fillMaxWidth().height(Web.headerHeight).background(Web.chrome).padding(start = if (showMenu) 8.dp else 16.dp, end = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(if (fixedSearch) 12.dp else 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (showMenu) Box {
            ShellIcon("Menu", MENU_ICON, Web.sideText) { menu = true }
            WebMenu(menu, { menu = false }) {
                WebMenuItem({ Text("Home") }, { menu = false; onHome() })
                Destination.entries.forEach { entry ->
                    WebMenuItem({ Text(entry.label) }, { menu = false; onDestination(entry) })
                }
                if (search != null) WebMenuItem({ Text("Jump to") }, { menu = false; onJump() })
            }
        }
        Box(if (fixedSearch) Modifier.weight(1f) else Modifier) {
            Brand(header = true, modifier = Modifier.height(Web.headerHeight).clickable(role = Role.Button, onClick = onHome))
            if (search == null && mentions > 0) Badge(Modifier.align(Alignment.TopEnd), containerColor = Web.error) {
                Text(if (mentions > 99) "99+" else mentions.toString())
            }
        }
        if (search != null) {
            Box(if (fixedSearch) Modifier.width(searchWidth) else Modifier.weight(1f)) {
                Row(Modifier.fillMaxWidth().height(28.dp).clickable(role = Role.Button, onClick = onSearch)
                    .background(Color.White.copy(alpha = .08f), Web.control)
                    .border(1.dp, Color.White.copy(alpha = .16f), Web.control).padding(horizontal = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    WebIcon(SEARCH_ICON, Web.sideText, Modifier.size(16.dp))
                    Text("Search $search…", Modifier.weight(1f), color = Web.sideText, style = MaterialTheme.typography.bodySmall,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (!showMenu) Text("Ctrl ⇧ F", Modifier.background(Color.White.copy(alpha = .12f), Web.control)
                        .padding(horizontal = 5.dp), color = Web.sideText, style = webText(10, line = 16), fontFamily = Web.mono)
                }
            }
        } else Spacer(Modifier.weight(1f))
        if (search != null) {
            Box {
                QuietButton(onMentions, modifier = Modifier.size(Web.rowHeight).semantics { contentDescription = "Recent mentions" },
                    contentPadding = PaddingValues(0.dp)) { Text("@", color = Web.sideText) }
                if (mentions > 0) Badge(Modifier.align(Alignment.TopEnd), containerColor = Web.error) {
                    Text(if (mentions > 99) "99+" else mentions.toString())
                }
            }
            ShellIcon("Saved messages", "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z", Web.sideText, onSaved)
        }
        Row(if (fixedSearch) Modifier.weight(1f) else Modifier,
            horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
            if (live != Connection.Connected && !showMenu) Text(live.label, color = Web.sideText, style = MaterialTheme.typography.bodySmall)
            Box {
                ShellIcon("Help", HELP_ICON, Web.sideText) { help = true }
                WebMenu(help, { help = false }) {
                    WebMenuItem({ Text("Keyboard shortcuts") }, { help = false; onShortcuts() })
                    if (search != null && !showMenu) WebMenuItem({ Text("Jump to") }, { help = false; onJump() })
                    if (account.admin) WebMenuItem({ Text("Ask Support to change Conclave") }, { help = false; onSupport() })
                }
            }
            AccountMenu(api, nav, account, live == Connection.Connected, live.label, status, onStatus, onError, onLogout)
        }
    }
}

@Composable
internal fun ShellIcon(label: String, path: String, color: Color = Web.text, onClick: () -> Unit) {
    Box(
        Modifier.size(Web.rowHeight).semantics { contentDescription = label }.clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { WebIcon(path, color, Modifier.size(18.dp)) }
}

private val shortcuts = listOf(
    "Ctrl K" to "Jump to a channel or DM",
    "Ctrl Shift F" to "Search this workspace",
    "Alt ↑ / ↓" to "Previous / next channel",
    "Alt Shift ↑ / ↓" to "Previous / next unread channel",
    "Ctrl /" to "Show keyboard shortcuts",
    "Ctrl Alt ↑ / ↓" to "Previous / next workspace",
    "Enter" to "Send the message",
    "Shift Enter" to "New line in the message",
    "↑ / ↓, Enter, Esc" to "Move, pick and close in the @mention list",
    "Esc" to "Cancel an edit, close a viewer",
)

@Composable
private fun ShortcutsDialog(close: () -> Unit) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    AlertDialog(
        modifier = Modifier.onPreviewKeyEvent { event ->
            if (event.type == KeyEventType.KeyDown &&
                (event.key == Key.Escape || (event.key == Key.Slash && (event.isCtrlPressed || event.isMetaPressed)))) {
                close()
                true
            } else false
        }.focusRequester(focus).focusable(),
        onDismissRequest = close,
        title = { Text("Keyboard shortcuts", style = MaterialTheme.typography.titleLarge) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                shortcuts.forEach { (keys, action) ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(action, Modifier.weight(1f))
                        Text(keys, Modifier.background(Web.surface2, Web.control).border(1.dp, Web.borderStrong, Web.control)
                            .padding(horizontal = 6.dp, vertical = 2.dp), fontFamily = Web.mono,
                            style = MaterialTheme.typography.labelMedium)
                    }
                    HorizontalDivider(color = Web.border)
                }
            }
        },
        confirmButton = { QuietButton(close) { Text("Close") } },
    )
}

@Composable
private fun WorkspaceRail(
    api: Api,
    connection: Connection,
    workspaces: List<Workspace>,
    unread: Map<String, Int>,
    mentions: JSONObject,
    globalBadges: Map<Destination, Int>,
    active: String?,
    screen: Screen,
    canReorder: Boolean,
    nav: Nav,
    reorder: (Int, Int) -> Unit,
    onError: (String) -> Unit,
) {
    Column(
        Modifier.width(Web.railWidth).fillMaxHeight().background(Web.chrome).padding(top = 4.dp, bottom = 12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        LazyColumn(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
            items(workspaces, key = { it.id }) { ws ->
                val index = workspaces.indexOf(ws)
                var move by remember { mutableStateOf(false) }
                val selected = ws.id == active
                val count = mentions.optInt(ws.id)
                val hasUnread = (unread[ws.id] ?: 0) > 0
                Box(
                    Modifier.size(52.dp).semantics {
                        contentDescription = ws.name + when { count > 0 -> ", $count mentions"; hasUnread -> ", unread messages"; else -> "" }
                        this.selected = selected
                    }
                        .combinedClickable(role = Role.Button, onLongClickLabel = "Reorder workspace",
                            onLongClick = if (canReorder && workspaces.size > 1) ({ move = true }) else null,
                            onClick = { if (!selected || screen !is Screen.Space) nav.push(Screen.Space(ws)) }),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.size(48.dp).then(if (selected) Modifier.border(2.dp, Web.sideText, Web.panel) else Modifier),
                        contentAlignment = Alignment.Center) {
                        WorkspaceLogoTile(api, ws, rail = true, active = selected)
                    }
                    if (count > 0) Badge(Modifier.align(Alignment.BottomEnd), containerColor = Color(0xFFE5484D)) {
                        Text(if (count > 99) "99+" else count.toString())
                    } else if (hasUnread) Box(Modifier.align(Alignment.BottomEnd).padding(4.dp).size(12.dp).background(Color(0xFFE5484D), CircleShape))
                    WebMenu(move, { move = false }) {
                        WebMenuItem({ Text("Move up") }, { move = false; reorder(index, index - 1) }, enabled = index > 0)
                        WebMenuItem({ Text("Move down") }, { move = false; reorder(index, index + 1) }, enabled = index < workspaces.lastIndex)
                    }
                }
            }
            item {
                Box(Modifier.size(52.dp, 40.dp).semantics { contentDescription = "All workspaces" }
                    .clickable(role = Role.Button) { nav.push(Screen.Home) }, contentAlignment = Alignment.Center) {
                    Box(Modifier.size(40.dp).border(1.dp, Color.White.copy(alpha = .32f), Web.panel), contentAlignment = Alignment.Center) {
                        WebIcon(ADD_ICON, Web.sideText)
                    }
                }
            }
            item {
                HorizontalDivider(Modifier.padding(bottom = 10.dp).width(40.dp),
                    color = Color.White.copy(alpha = .16f))
            }
            items(Destination.entries) { destination ->
                val count = globalBadges[destination] ?: 0
                val selected = screen == Screen.Global(destination) || (destination == Destination.Sessions && screen is Screen.Terminal) ||
                    (destination == Destination.Agents && screen is Screen.AgentDetail)
                Box(
                    Modifier.size(48.dp, Web.buttonHeight).semantics {
                        contentDescription = destination.label + if (count > 0) ", $count waiting" else ""
                        this.selected = selected
                    }
                        .clickable(role = Role.Button) { nav.push(Screen.Global(destination)) },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.size(40.dp, 36.dp).background(if (selected) Color.White.copy(alpha = .16f) else Color.Transparent, Web.control),
                        contentAlignment = Alignment.Center) {
                        WebIcon(destination.icon, if (selected) Color.White else Web.sideText)
                    }
                    if (count > 0) Badge(Modifier.align(Alignment.BottomEnd), containerColor = Color(0xFFE5484D)) {
                        Text(if (count > 99) "99+" else count.toString())
                    }
                }
            }
        }
        EmergencyStop(api, connection, nav, onError)
    }
}

@Composable
private fun EmergencyStop(api: Api, connection: Connection, nav: Nav, onError: (String) -> Unit) {
    var stopped by remember { mutableStateOf<Boolean?>(null) }
    var confirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(connection, api.estopRevision) {
        if (connection != Connection.Connected || busy) return@LaunchedEffect
        runCatching { JSONObject(api.get("api/agents/estop")).getBoolean("active") }
            .onSuccess { stopped = it }
            .onFailure { if (it is Unauthorized) nav.signedOut() }
    }
    val active = stopped ?: return
    fun set(on: Boolean) {
        busy = true
        scope.launch {
            runCatching { JSONObject(api.post("api/agents/estop", JSONObject().put("on", on))).getBoolean("active") }
                .onSuccess { stopped = it }
                .onFailure { if (it is Unauthorized) nav.signedOut() else onError(it.message ?: "The emergency stop did not change.") }
            busy = false
        }
    }
    Box(
        Modifier.height(Web.smallButtonHeight).fillMaxWidth().semantics {
            contentDescription = if (active) "Agents are stopped. Let them run again." else "Emergency stop: stop every agent"
        }.clickable(enabled = !busy, role = Role.Button) { if (active) set(false) else confirm = true },
        contentAlignment = Alignment.Center,
    ) {
        val red = Color(0xFFE5484D)
        Box(Modifier.size(48.dp, 36.dp).background(if (active) red else red.copy(alpha = .16f), Web.control)
            .border(1.dp, if (active) Color.Transparent else red.copy(alpha = .6f), Web.control),
            contentAlignment = Alignment.Center) {
            Text(if (active) "Resume" else "STOP", color = if (active) Color.White else Color(0xFFFFB4B6),
                style = webText(11, FontWeight.Bold))
        }
    }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text("Emergency stop") },
        text = { Text("Stop every agent now? Loops pause, reviews end, and no agent session can start.") },
        dismissButton = { QuietButton({ confirm = false }) { Text("Cancel") } },
        confirmButton = { PrimaryButton({ confirm = false; set(true) }) { Text("STOP") } },
    )
}

@Composable
internal fun HomeScreen(api: Api, name: String, workspaces: List<Workspace>?, error: String?, unread: Map<String, Int>,
                        nav: Nav) {
    var hub by remember { mutableStateOf<String?>(null) }
    var agents by remember { mutableStateOf<Map<String, Agent>>(emptyMap()) }
    var cases by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    val liveMeetings = remember { androidx.compose.runtime.mutableStateMapOf<String, Boolean>() }
    val uri = androidx.compose.ui.platform.LocalUriHandler.current
    LaunchedEffect(api, workspaces) {
        apiAttempt(nav, {}) { JSONObject(api.get("api/member")) }?.let {
            if (it.optBoolean("configured")) hub = it.str("hubUrl")
        }
        if (hub != null) return@LaunchedEffect
        launch { apiAttempt(nav, {}) { Parse.agents(api.get("api/agents")).associateBy { it.id } }?.let { agents = it } }
        launch {
            apiAttempt(nav, {}) {
                JSONArray(api.get("api/cases")).objects { it }.associate { it.optString("name") to it.optString("path") }
            }?.let { cases = it }
        }
        workspaces.orEmpty().forEach { ws ->
            launch {
                apiAttempt(nav, {}) { Parse.meetings(api.get("api/workspaces/${enc(ws.id)}/meetings")) }?.let {
                    liveMeetings[ws.id] = it.any { meeting -> meeting.state in setOf("running", "paused") }
                }
            }
        }
    }
    val hubUrl = hub
    if (hubUrl != null) {
        Page("This computer works for a hub") {
            Text("It is a member of the hub at $hubUrl. Your workspaces, agents and chat live there.")
            QuietButton({ openWebUrl(uri, hubUrl) }) { Text("Open the hub's page") }
            Text("Keep Conclave running here so the hub can send it work.", color = Web.muted)
        }
        return
    }
    val create: @Composable () -> Unit = {
        PrimaryButton({ nav.push(Screen.NewWorkspace) }) { Text("+ Create a new workspace") }
    }
    Page("Welcome back" + if (name.isBlank()) "" else ", $name",
        lead = "Open a workspace, or make a new one for another project.",
        action = if (!workspaces.isNullOrEmpty()) create else null) {
        error?.let { ErrorBanner(it) }
        if (workspaces == null && error == null) Text("Loading…", color = Web.muted)
        if (workspaces != null) {
            if (workspaces.isEmpty()) {
                WorkBox {
                    Strong("No workspaces yet")
                    Meta("A workspace brings a project folder, agents and chat together.")
                    create()
                }
            } else {
                Section("Your workspaces")
                WorkGrid(workspaces.sortedByDescending { api.deviceLong("opened:${it.id}") }) { ws, modifier ->
                    Surface(modifier, shape = Web.panel, border = androidx.compose.foundation.BorderStroke(Web.stroke, Web.border)) {
                        Column(Modifier.fillMaxWidth().clickable { nav.push(Screen.Space(ws)) }
                            .padding(horizontal = 16.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                WorkspaceLogoTile(api, ws)
                                Column(Modifier.weight(1f)) {
                                    Text(ws.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    val team = "${ws.agents.size} " + if (ws.agents.size == 1) "agent" else "agents"
                                    val lead = ws.lead?.let(agents::get)?.name?.let { " · led by $it" }.orEmpty()
                                    val host = if (ws.host == "local") "this computer" else ws.host
                                    Text("$team$lead · $host", color = Web.muted, style = MaterialTheme.typography.bodySmall)
                                    Text(cases[ws.caseName] ?: ws.caseName, color = Web.muted, style = MaterialTheme.typography.bodySmall,
                                        fontFamily = Web.mono, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                            Actions {
                                val opened = api.deviceLong("opened:${ws.id}")
                                if (opened > 0L) {
                                    val seconds = (System.currentTimeMillis() - opened).coerceAtLeast(0L) / 1000
                                    val whenOpened = when {
                                        seconds < 60 -> "just now"
                                        seconds < 3600 -> "${seconds / 60} min ago"
                                        seconds < 86400 -> "${seconds / 3600} h ago"
                                        else -> java.text.DateFormat.getDateInstance().format(java.util.Date(opened))
                                    }
                                    Text("opened $whenOpened", color = Web.muted, style = MaterialTheme.typography.bodySmall)
                                }
                                if (liveMeetings[ws.id] == true) Text("Meeting live", color = Web.accent)
                                val count = unread[ws.id] ?: 0
                                if (count > 0) Text("$count unread", color = Web.accent)
                                Row(horizontalArrangement = Arrangement.spacedBy((-8).dp)) {
                                    ws.agents.take(4).mapNotNull(agents::get).forEach { agent ->
                                        Box(Modifier.background(Web.surface, CircleShape).padding(2.dp)) {
                                            ChatAvatar(api, agent.id, agent.name, "agent", agent.avatar, 28.dp)
                                        }
                                    }
                                }
                                Text("→")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OtaUpdateBanner(api: Api, context: android.content.Context, scope: kotlinx.coroutines.CoroutineScope) {
    val st = OtaUpdater.state
    val release = when (st) {
        is OtaState.Available -> st.release
        is OtaState.NeedsPermission -> st.release
        is OtaState.Downloading -> st.release
        is OtaState.Installing -> st.release
        is OtaState.Failed -> st.release
        else -> null
    } ?: return
    if (st is OtaState.Available && OtaUpdater.dismissedVersionCode == release.versionCode) return

    val label = when (st) {
        is OtaState.Available -> "Conclave ${release.versionName} is available."
        is OtaState.NeedsPermission -> "Allow Conclave to install updates in Settings, then tap Retry."
        is OtaState.Downloading -> {
            val pct = if (st.total > 0) " (${(st.bytes * 100 / st.total).coerceIn(0, 100)}%)" else ""
            "Downloading ${release.versionName}$pct…"
        }
        is OtaState.Installing -> "Preparing ${release.versionName} installer…"
        is OtaState.Failed -> "Update failed: ${st.message}"
        else -> ""
    }
    Row(
        Modifier.fillMaxWidth().background(Color(0xFF0F766E)).padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(label, Modifier.weight(1f), color = Color.White, style = MaterialTheme.typography.labelLarge)
        when (st) {
            is OtaState.Available, is OtaState.NeedsPermission, is OtaState.Failed -> {
                QuietButton({ scope.launch { OtaUpdater.downloadAndInstall(api, context, release) } }) {
                    Text(if (st is OtaState.Available) "Update" else "Retry", color = Color.White)
                }
                ShellIcon("Dismiss update", CLOSE_ICON, Color.White) {
                    OtaUpdater.dismissBanner(release.versionCode)
                }
            }
            else -> Unit
        }
    }
}
