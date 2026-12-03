package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal data class SidebarCategory(val id: String, val name: String, val items: List<String>) {
    fun jsonValue() = json("id" to id, "name" to name, "items" to JSONArray(items))
}

internal data class SidebarPrefs(
    val favs: List<String> = emptyList(),
    val muted: List<String> = emptyList(),
    val left: List<String> = emptyList(),
    val categories: List<SidebarCategory> = emptyList(),
    val sort: String = "manual",
    val order: List<String> = emptyList(),
    val collapsed: List<String> = emptyList(),
) {
    fun jsonValue() = json("favs" to JSONArray(favs), "muted" to JSONArray(muted), "left" to JSONArray(left),
        "categories" to JSONArray(categories.map { it.jsonValue() }), "sort" to sort, "order" to JSONArray(order),
        "collapsed" to JSONArray(collapsed))

    fun moving(id: String, group: String, before: String? = null): SidebarPrefs {
        fun List<String>.insert(): List<String> = (this - id).toMutableList().apply {
            add(before?.let { indexOf(it) }?.takeIf { it >= 0 } ?: size, id)
        }
        return copy(
            favs = if (group == "favorites") favs.insert() else favs - id,
            categories = categories.map { it.copy(items = if (it.id == group) it.items.insert() else it.items - id) },
            order = if (group in setOf("channels", "dms")) order.insert() else order - id,
            sort = if (before != null) "manual" else sort,
        )
    }

    companion object {
        fun parse(o: JSONObject?) = SidebarPrefs(o?.optJSONArray("favs").strings(), o?.optJSONArray("muted").strings(),
            o?.optJSONArray("left").strings(), o?.optJSONArray("categories").objects {
                SidebarCategory(it.getString("id"), it.getString("name"), it.optJSONArray("items").strings())
            }, o?.optString("sort", "manual") ?: "manual", o?.optJSONArray("order").strings(), o?.optJSONArray("collapsed").strings())
    }
}

internal fun List<String>.toggle(id: String) = if (id in this) this - id else this + id

internal data class ChatInput(val title: String, val label: String, val initial: String = "", val max: Int = 60,
                              val hint: String = "", val button: String = "Save", val allowEmpty: Boolean = false,
                              val save: suspend (String) -> Unit)

@Composable
internal fun ChatInputDialog(input: ChatInput, nav: Nav, close: () -> Unit) {
    var text by remember(input) { mutableStateOf(input.initial) }
    ActionDialog(input.title, input.button, nav, close, enabled = input.allowEmpty || text.isNotBlank(),
        perform = { input.save(text.trim()) }) {
        OutlinedTextField(text, { text = it.take(input.max) }, label = { Text(input.label) },
            placeholder = { if (input.hint.isNotEmpty()) Text(input.hint) },
            singleLine = input.max <= 60, modifier = Modifier.fillMaxWidth())
    }
}

internal enum class ChannelAction { Read, Favorite, Mute, Move, Link, Info, Rename, Topic, Notify, Leave, Archive }

@Composable
internal fun ChannelMenu(channel: Channel, prefs: SidebarPrefs, unread: Boolean, close: () -> Unit,
                         action: (ChannelAction) -> Unit) {
    val dm = channel.agentId != null
    fun run(item: ChannelAction) { close(); action(item) }
    DropdownMenuItem({ Text(if (dm) "About " + channel.label else "View info") }, { run(ChannelAction.Info) })
    if (unread) DropdownMenuItem({ Text("Mark as read") }, { run(ChannelAction.Read) })
    DropdownMenuItem({ Text(if (channel.id in prefs.favs) "Remove from favorites" else "Add to favorites") },
        { run(ChannelAction.Favorite) })
    val mute = if (channel.id in prefs.muted) "Unmute" else "Mute"
    DropdownMenuItem({ Text(mute + if (dm) " conversation" else " channel") }, { run(ChannelAction.Mute) })
    DropdownMenuItem({ Text("Move to…") }, { run(ChannelAction.Move) })
    DropdownMenuItem({ Text("Copy link") }, { run(ChannelAction.Link) })
    if (!dm && !channel.archived) {
        DropdownMenuItem({ Text("Rename channel…") }, { run(ChannelAction.Rename) })
        DropdownMenuItem({ Text("Edit topic…") }, { run(ChannelAction.Topic) })
    }
    DropdownMenuItem({ Text("Notification preferences…") }, { run(ChannelAction.Notify) })
    if (!dm && !channel.archived && channel.id != "general") {
        DropdownMenuItem({ Text("Leave channel") }, { run(ChannelAction.Leave) })
    }
    if (!dm && channel.id !in setOf("general", "tasks")) {
        DropdownMenuItem({ Text(if (channel.archived) "Unarchive channel" else "Archive channel") }, { run(ChannelAction.Archive) })
    }
}

private data class SideGroup(val id: String, val title: String, val channels: List<Channel>, val category: SidebarCategory? = null)
private data class DropTarget(val group: String, val before: String?, val bounds: Rect)

@Composable
internal fun ChatSidebar(
    api: Api, ws: Workspace, channels: List<Channel>, meetings: List<Meeting>, current: String,
    unread: Map<String, Int>, lastTs: Map<String, Long>, prefs: SidebarPrefs, drafts: Set<String>,
    status: JSONObject, mod: Modifier, onChannel: (String) -> Unit, onMeeting: (Meeting) -> Unit,
    onNewMeeting: () -> Unit, onSettings: () -> Unit, onNewChannel: () -> Unit, onBrowse: () -> Unit,
    update: (SidebarPrefs) -> Unit, onAction: (Channel, ChannelAction) -> Unit, ask: (ChatInput) -> Unit,
    save: suspend (SidebarPrefs) -> Unit, threadUnread: Int, saved: Int, openPanel: ((String) -> Unit)?,
) {
    var unreads by remember { mutableStateOf(api.deviceInt("sidebarUnreads") == 1) }
    var menu by remember { mutableStateOf("") }
    var dragging by remember { mutableStateOf<Channel?>(null) }
    var over by remember { mutableStateOf<DropTarget?>(null) }
    val targets = remember { mutableMapOf<String, DropTarget>() }
    val latestPrefs by rememberUpdatedState(prefs)
    val move by rememberUpdatedState(update)
    val visible = channels.filter { it.id == current || (!it.archived && it.id !in prefs.left) }
    val byId = visible.associateBy { it.id }
    val custom = prefs.categories.flatMap { it.items }.toSet()
    val other = visible.filter { it.id !in custom && it.id !in prefs.favs }
    fun sorted(values: List<Channel>, order: List<String>): List<Channel> {
        val allowed = values.filter { !unreads || it.id == current || ((unread[it.id] ?: 0) > 0 && it.id !in prefs.muted) }
        return when (prefs.sort) {
            "alpha" -> allowed.sortedBy { it.label.lowercase() }
            "recent" -> allowed.sortedByDescending { lastTs[it.id] ?: 0L }
            else -> allowed.sortedBy { order.indexOf(it.id).takeIf { i -> i >= 0 } ?: Int.MAX_VALUE }
        }
    }
    val groups = listOf(SideGroup("favorites", "Favorites", sorted(prefs.favs.mapNotNull(byId::get), prefs.favs))) +
        prefs.categories.map { SideGroup(it.id, it.name, sorted(it.items.filterNot { id -> id in prefs.favs }.mapNotNull(byId::get), it.items), it) } +
        listOf(SideGroup("channels", "Channels", sorted(other.filter { it.agentId == null }, prefs.order)),
            SideGroup("dms", "Direct messages", sorted(other.filter { it.agentId != null }, prefs.order)))

    fun validGroup(group: String, channel: Channel) =
        (group != "channels" || channel.agentId == null) && (group != "dms" || channel.agentId != null)

    Column(mod.background(Web.side)) {
        Row(Modifier.fillMaxWidth().height(52.dp).padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable(onClick = onSettings)) {
                Text(ws.name, color = Color.White, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(if (ws.host == "local") "This computer" else ws.host, color = Web.sideText, style = MaterialTheme.typography.labelMedium)
            }
            ShellIcon("Workspace settings", Destination.Settings.icon, Web.sideText, onSettings)
        }
        HorizontalDivider(color = Color.White.copy(alpha = .12f))
        Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box {
                TextButton({ menu = "new" }, modifier = Modifier.semantics { contentDescription = "New message" },
                    contentPadding = PaddingValues(horizontal = 8.dp)) { Text("＋", color = Color.White) }
                DropdownMenu(menu == "new", { menu = "" }) {
                    DropdownMenuItem({ Text("New channel") }, { menu = ""; onNewChannel() })
                    DropdownMenuItem({ Text("Browse channels") }, { menu = ""; onBrowse() })
                    channels.filter { it.agentId != null }.forEach { dm ->
                        DropdownMenuItem({ Text(dm.label) }, { menu = ""; onChannel(dm.id) })
                    }
                }
            }
            TextButton({
                unreads = !unreads
                api.saveDeviceInt("sidebarUnreads", if (unreads) 1 else 0)
            }) { Text(if (unreads) "✓ Unreads" else "Unreads", color = if (unreads) Color.White else Web.sideText) }
        }

        LazyColumn(Modifier.weight(1f)) {
            if (openPanel != null) items(listOf("Threads", "Workspace files", "Drafts", "Scheduled", "Saved")) { panel ->
                TextButton({ openPanel(panel) }, Modifier.fillMaxWidth().padding(horizontal = 6.dp)) {
                    Text(if (panel == "Workspace files") "Files and links" else panel, Modifier.weight(1f), color = Web.sideText)
                    if (panel == "Threads" && threadUnread > 0) Badge(containerColor = Web.brand, contentColor = Web.text) {
                        Text(threadUnread.toString())
                    }
                    if (panel == "Saved" && saved > 0) Text(saved.toString(), color = Web.sideText)
                }
            }
            groups.forEach { group ->
                val folded = group.id in prefs.collapsed
                item("section-" + group.id) {
                    DisposableEffect(group.id) { onDispose { targets.remove("section-" + group.id) } }
                    Row(Modifier.fillMaxWidth().onGloballyPositioned {
                        targets["section-" + group.id] = DropTarget(group.id, null, it.boundsInRoot())
                    }.background(if (over?.group == group.id && over?.before == null) Color.White.copy(alpha = .18f) else Color.Transparent),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text((if (folded) "▸ " else "▾ ") + group.title, Modifier.weight(1f)
                            .clickable { update(prefs.copy(collapsed = prefs.collapsed.toggle(group.id))) }.padding(10.dp),
                            color = Web.sideText, style = MaterialTheme.typography.labelLarge)
                        Box {
                            TextButton({ menu = group.id }, modifier = Modifier.width(42.dp).semantics { contentDescription = group.title + " menu" },
                                contentPadding = PaddingValues(0.dp)) { Text("⋯", color = Web.sideText) }
                            DropdownMenu(menu == group.id, { menu = "" }) {
                                listOf("manual" to "Sort: manually (drag)", "alpha" to "Sort: A–Z", "recent" to "Sort: recent activity")
                                    .forEach { (id, label) ->
                                        DropdownMenuItem({ Text((if (prefs.sort == id) "✓ " else "") + label) },
                                            { menu = ""; update(prefs.copy(sort = id)) })
                                    }
                                DropdownMenuItem({ Text("New category…") }, { menu = ""; ask(newCategoryInput(prefs, save = save)) })
                                group.category?.let { category ->
                                    DropdownMenuItem({ Text("Rename category…") }, {
                                        menu = ""
                                        ask(ChatInput("Rename category", "Name", category.name, max = 40) { name ->
                                            save(prefs.copy(categories = prefs.categories.map { if (it.id == category.id) it.copy(name = name) else it }))
                                        })
                                    })
                                    DropdownMenuItem({ Text("Delete category") }, {
                                        menu = ""
                                        update(prefs.copy(categories = prefs.categories - category, collapsed = prefs.collapsed - group.id))
                                    })
                                }
                            }
                        }
                    }
                }
                if (!folded) {
                    if (group.category != null && group.channels.isEmpty()) item {
                        Text("Drag channels here", Modifier.padding(start = 16.dp, bottom = 8.dp), color = Web.sideText)
                    }
                    items(group.channels, key = { "row-" + group.id + "-" + it.id }) { ch ->
                        DisposableEffect(ch.id) { onDispose { targets.remove(ch.id) } }
                        val labelColor = if (ch.id == current || ((unread[ch.id] ?: 0) > 0 && ch.id !in prefs.muted)) Color.White else Web.sideText
                        val highlighted = ch.id == current || over?.before == ch.id
                        Row(Modifier.fillMaxWidth().padding(horizontal = 7.dp).clip(Web.row)
                            .onGloballyPositioned { targets[ch.id] = DropTarget(group.id, ch.id, it.boundsInRoot()) }
                            .background(if (highlighted) Color.White.copy(alpha = .14f) else Color.Transparent)
                            .pointerInput(ch.id, group.id) {
                                var point = Offset.Zero
                                detectDragGesturesAfterLongPress(onDragStart = { local ->
                                    val bounds = targets[ch.id]?.bounds
                                    if (bounds != null) {
                                        point = bounds.topLeft + local
                                        dragging = ch
                                    }
                                }, onDragEnd = {
                                    val target = over
                                    if (dragging != null && target != null && target.before != ch.id) {
                                        move(latestPrefs.moving(ch.id, target.group, target.before))
                                    }
                                    dragging = null
                                    over = null
                                }, onDragCancel = { dragging = null; over = null }) { change, amount ->
                                    change.consume()
                                    point += amount
                                    over = targets.values.firstOrNull { point in it.bounds && validGroup(it.group, ch) }
                                }
                            },
                            verticalAlignment = Alignment.CenterVertically) {
                            val n = (unread[ch.id] ?: 0).takeUnless { ch.id in prefs.muted } ?: 0
                            Row(Modifier.weight(1f).heightIn(min = 42.dp).clickable { onChannel(ch.id) }.padding(start = 7.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (ch.agentId != null) {
                                    ChatAvatar(api, ch.agentId, ch.label, "agent", ch.avatar, 20.dp)
                                    val active = status.optJSONObject(ch.agentId)
                                    val dot = when {
                                        active?.optBoolean("working") == true -> Web.working
                                        active?.optBoolean("alive") == true -> Web.ok
                                        else -> Web.sideText
                                    }
                                    Box(Modifier.size(8.dp).background(dot, androidx.compose.foundation.shape.CircleShape))
                                }
                                Text(ch.label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, color = labelColor,
                                    fontWeight = if (n > 0 || ch.id == current) FontWeight.Bold else FontWeight.Normal)
                                if (ch.id in drafts) Text("✎", color = Web.sideText, modifier = Modifier.semantics { contentDescription = "Draft" })
                                if (n > 0) Badge { Text(if (n >= 50) "50+" else n.toString()) }
                            }
                            Box {
                                TextButton({ menu = ch.id }, modifier = Modifier.width(40.dp).semantics { contentDescription = ch.label + " menu" },
                                    contentPadding = PaddingValues(0.dp)) { Text("⋯", color = Web.sideText) }
                                DropdownMenu(menu == ch.id, { menu = "" }) {
                                    ChannelMenu(ch, prefs, n > 0, { menu = "" }) { onAction(ch, it) }
                                    if (prefs.sort == "manual") {
                                        val index = group.channels.indexOf(ch)
                                        DropdownMenuItem({ Text("Move up") }, {
                                            menu = ""; update(prefs.moving(ch.id, group.id, group.channels[index - 1].id))
                                        }, enabled = index > 0)
                                        DropdownMenuItem({ Text("Move down") }, {
                                            menu = ""; update(prefs.moving(ch.id, group.id, group.channels.getOrNull(index + 2)?.id))
                                        }, enabled = index < group.channels.lastIndex)
                                    }
                                }
                            }
                        }
                    }
                }
                if (group.id == "channels" && !folded && !unreads) item {
                    Column {
                        TextButton(onNewChannel) { Text("＋ Add channel", color = Web.sideText) }
                        TextButton(onBrowse) { Text("⌕ Browse channels", color = Web.sideText) }
                    }
                }
            }
            if (!unreads) {
                item {
                    Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Meetings", Modifier.weight(1f), color = Web.sideText, style = MaterialTheme.typography.labelLarge)
                        TextButton(onNewMeeting) { Text("Start a meeting", color = Web.sideText) }
                    }
                }
                items(meetings.take(8), key = { "meeting-" + it.id }) { m ->
                    TextButton({ onMeeting(m) }) {
                        Text((if (m.state == "running") "● " else "◷ ") + m.topic, color = Web.sideText,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        dragging?.let { Text("Move " + it.label, Modifier.padding(8.dp), color = Color.White) }
    }
}

internal fun newCategoryInput(prefs: SidebarPrefs, channel: String? = null, save: suspend (SidebarPrefs) -> Unit) =
    ChatInput("New category", "Name", max = 40) { name ->
        val id = "cat-" + UUID.randomUUID().toString().take(8)
        val next = prefs.copy(categories = prefs.categories + SidebarCategory(id, name, emptyList()))
        save(if (channel == null) next else next.moving(channel, id))
    }

@Composable
internal fun BrowseChannels(channels: List<Channel>, current: String, left: List<String>, close: () -> Unit,
                            view: (Channel) -> Unit, join: (Channel) -> Unit, unarchive: (Channel) -> Unit) {
    var query by remember { mutableStateOf("") }
    var archived by remember { mutableStateOf(false) }
    val list = channels.filter { it.agentId == null && it.archived == archived &&
        (it.id + " " + it.label + " " + it.topic).contains(query.trim(), ignoreCase = true) }
    AlertDialog(onDismissRequest = close, title = { Text("Browse channels") }, text = {
        Column {
            OutlinedTextField(query, { query = it }, placeholder = { Text("Search channels") }, singleLine = true)
            CheckLabel("Archived channels", archived) { archived = it }
            if (list.isEmpty()) Text(if (archived) "No archived channels." else "No channels match.")
            LazyColumn(Modifier.heightIn(max = 320.dp)) {
                items(list, key = { it.id }) { ch ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            val tags = (if (ch.id in left) " · Left" else "") + if (ch.id == current) " · Open" else ""
                            Text(ch.label + tags, fontWeight = FontWeight.SemiBold)
                            Text(ch.topic.ifBlank { "No topic" }, color = Web.muted)
                        }
                        TextButton({ view(ch) }) { Text("View") }
                        if (archived) TextButton({ unarchive(ch) }) { Text("Unarchive") }
                        else if (ch.id in left) TextButton({ join(ch) }) { Text("Join") }
                    }
                }
            }
        }
    }, confirmButton = { TextButton(close) { Text("Close") } })
}
