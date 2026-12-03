package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale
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
        WebField(text, { text = it.take(input.max) }, label = input.label,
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
    WebMenuItem({ Text(if (dm) "About " + channel.label else "View info") }, { run(ChannelAction.Info) })
    if (unread) WebMenuItem({ Text("Mark as read") }, { run(ChannelAction.Read) })
    WebMenuItem({ Text(if (channel.id in prefs.favs) "Remove from favorites" else "Add to favorites") },
        { run(ChannelAction.Favorite) })
    val mute = if (channel.id in prefs.muted) "Unmute" else "Mute"
    WebMenuItem({ Text(mute + if (dm) " conversation" else " channel") }, { run(ChannelAction.Mute) })
    WebMenuItem({ Text("Move to…") }, { run(ChannelAction.Move) })
    WebMenuItem({ Text("Copy link") }, { run(ChannelAction.Link) })
    if (!dm && !channel.archived) {
        WebMenuItem({ Text("Rename channel…") }, { run(ChannelAction.Rename) })
        WebMenuItem({ Text("Edit topic…") }, { run(ChannelAction.Topic) })
    }
    WebMenuItem({ Text("Notification preferences…") }, { run(ChannelAction.Notify) })
    if (!dm && !channel.archived && channel.id != "general") {
        WebMenuItem({ Text("Leave channel") }, { run(ChannelAction.Leave) })
    }
    if (!dm && channel.id !in setOf("general", "tasks")) {
        WebMenuItem({ Text(if (channel.archived) "Unarchive channel" else "Archive channel") }, { run(ChannelAction.Archive) })
    }
}

private data class SideGroup(val id: String, val title: String, val channels: List<Channel>, val category: SidebarCategory? = null)
private data class DropTarget(val group: String, val before: String?, val bounds: Rect)

@Composable
internal fun ChatSidebar(
    api: Api, ws: Workspace, agents: List<Agent>, channels: List<Channel>, meetings: List<Meeting>, current: String?,
    unread: Map<String, Int>, lastTs: Map<String, Long>, prefs: SidebarPrefs, drafts: Set<String>,
    status: JSONObject, mod: Modifier, onChannel: (String) -> Unit, onMeeting: (String) -> Unit, admin: Boolean,
    onNewMeeting: () -> Unit, onSettings: () -> Unit, onNewChannel: () -> Unit, onBrowse: () -> Unit,
    update: (SidebarPrefs) -> Unit, onAction: (Channel, ChannelAction) -> Unit, ask: (ChatInput) -> Unit,
    save: suspend (SidebarPrefs) -> Unit, threadUnread: Int, saved: Int, openPanel: (String) -> Unit,
) {
    var query by remember(ws.id) { mutableStateOf("") }
    val search = query.trim()
    val agentById = remember(agents) { agents.associateBy(Agent::id) }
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
        val allowed = values.filter {
            val unreadMatch = !unreads || it.id == current || ((unread[it.id] ?: 0) > 0 && it.id !in prefs.muted)
            unreadMatch && (search.isEmpty() || it.label.contains(search, ignoreCase = true) ||
                (it.agentId?.let(agentById::get)?.cli?.contains(search, ignoreCase = true) == true))
        }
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
        Row(Modifier.fillMaxWidth().height(60.dp).padding(start = 16.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable(onClick = onSettings)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    WorkspaceLogoTile(api, ws, size = 24.dp)
                    Text(ws.name + " ⌄", color = Color.White, style = MaterialTheme.typography.titleMedium,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                val host = if (ws.host == "local") "This computer" else ws.host
                Text(host + (ws.lead?.let { " · Lead: " + (agentById[it]?.name ?: it) }).orEmpty(),
                    color = Web.sideText, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            SideHeaderIcon("Workspace settings", Destination.Settings.icon, onSettings)
            Spacer(Modifier.width(4.dp))
            Box {
                SideHeaderIcon("New message", "M16 3l5 5L9 20l-6 1 1-6zM13 6l5 5") { menu = "new" }
                WebMenu(menu == "new", { menu = "" }) {
                    WebMenuItem({ Text("New channel") }, { menu = ""; onNewChannel() })
                    WebMenuItem({ Text("Browse channels") }, { menu = ""; onBrowse() })
                    channels.filter { it.agentId != null }.forEach { dm ->
                        WebMenuItem({ Text(dm.label) }, { menu = ""; onChannel(dm.id) })
                    }
                }
            }
        }
        HorizontalDivider(color = Color.White.copy(alpha = .12f))
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            val filterLabel = "Find a channel or agent"
            WebField(query, { query = it }, Modifier.weight(1f).semantics { contentDescription = filterLabel },
                placeholder = { Text(filterLabel, maxLines = 1, overflow = TextOverflow.Clip, softWrap = false) },
                singleLine = true, height = 28.dp, dark = true)
            WebButton({
                unreads = !unreads
                api.saveDeviceInt("sidebarUnreads", if (unreads) 1 else 0)
            }, Modifier.semantics { selected = unreads }, true,
                if (unreads) Color.White else Web.sideText, Color.White.copy(alpha = if (unreads) .16f else .08f),
                Color.Transparent, 28.dp, PaddingValues(horizontal = 8.dp)) {
                Text("Unreads", style = MaterialTheme.typography.labelSmall)
            }
        }

        LazyColumn(Modifier.weight(1f)) {
            items(listOf("Threads", "Workspace files", "Drafts", "Scheduled", "Saved")) { panel ->
                QuietButton({ openPanel(panel) }, Modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 20.dp)) {
                    Text(if (panel == "Workspace files") "Files and links" else panel, Modifier.weight(1f), color = Web.sideText,
                        style = MaterialTheme.typography.bodyMedium)
                    if (panel == "Threads" && threadUnread > 0) Badge(containerColor = Web.brand, contentColor = Web.text) {
                        Text(threadUnread.toString())
                    }
                    if (panel == "Saved" && saved > 0) Text(saved.toString(), color = Web.sideText)
                }
            }
            groups.filter { group ->
                (search.isEmpty() || group.channels.isNotEmpty()) &&
                    (group.id != "favorites" || group.channels.isNotEmpty() || dragging != null)
            }.forEach { group ->
                val folded = group.id in prefs.collapsed
                item("section-" + group.id) {
                    DisposableEffect(group.id) { onDispose { targets.remove("section-" + group.id) } }
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp).height(Web.rowHeight).onGloballyPositioned {
                        targets["section-" + group.id] = DropTarget(group.id, null, it.boundsInRoot())
                    }.background(if (over?.group == group.id && over?.before == null) Color.White.copy(alpha = .18f) else Color.Transparent),
                        verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f).fillMaxHeight()
                            .clickable { update(prefs.copy(collapsed = prefs.collapsed.toggle(group.id))) }.padding(start = 10.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            WebIcon(if (folded) "M9 6l6 6-6 6" else "M6 9l6 6 6-6", Web.sideText, Modifier.size(12.dp))
                            SideSectionTitle(group.title)
                        }
                        Box {
                            QuietButton({ menu = group.id }, modifier = Modifier.width(28.dp).semantics { contentDescription = group.title + " menu" },
                                contentPadding = PaddingValues(0.dp)) { Text("⋯", color = Web.sideText) }
                            WebMenu(menu == group.id, { menu = "" }) {
                                listOf("manual" to "Sort: manually (drag)", "alpha" to "Sort: A–Z", "recent" to "Sort: recent activity")
                                    .forEach { (id, label) ->
                                        WebMenuItem({ Text((if (prefs.sort == id) "✓ " else "") + label) },
                                            { menu = ""; update(prefs.copy(sort = id)) })
                                    }
                                WebMenuItem({ Text("New category…") }, { menu = ""; ask(newCategoryInput(prefs, save = save)) })
                                group.category?.let { category ->
                                    WebMenuItem({ Text("Rename category…") }, {
                                        menu = ""
                                        ask(ChatInput("Rename category", "Name", category.name, max = 40) { name ->
                                            save(prefs.copy(categories = prefs.categories.map { if (it.id == category.id) it.copy(name = name) else it }))
                                        })
                                    })
                                    WebMenuItem({ Text("Delete category") }, {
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
                        Row(Modifier.fillMaxWidth()
                            .onGloballyPositioned { targets[ch.id] = DropTarget(group.id, ch.id, it.boundsInRoot()) }
                            .background(if (highlighted) Color.White.copy(alpha = .08f) else Color.Transparent)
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
                            if (ch.id == current) Box(Modifier.width(4.dp).height(Web.rowHeight).background(Web.brand, Web.control))
                            else Spacer(Modifier.width(4.dp))
                            Row(Modifier.weight(1f).heightIn(min = Web.rowHeight).clickable { onChannel(ch.id) }.padding(start = 16.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (ch.agentId != null) {
                                    val active = status.optJSONObject(ch.agentId)
                                    val dot = when {
                                        active?.optBoolean("working") == true -> Web.working
                                        active?.optBoolean("alive") == true -> Web.ok
                                        else -> Web.sideText
                                    }
                                    val circle = androidx.compose.foundation.shape.CircleShape
                                    Box {
                                        ChatAvatar(api, ch.agentId, ch.label, "agent", ch.avatar, 20.dp)
                                        Box(Modifier.align(Alignment.BottomEnd).offset(x = 2.dp, y = 2.dp).size(9.dp)
                                            .background(dot, circle).border(Web.stroke, Web.side, circle))
                                    }
                                }
                                val label = if (ch.agentId == null && ch.label.startsWith("#")) "#  " + ch.label.drop(1) else ch.label
                                Text(label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, color = labelColor,
                                    fontWeight = if (n > 0 || ch.id == current) FontWeight.Bold else FontWeight.Normal)
                                ch.agentId?.let(agentById::get)?.cli?.takeIf(String::isNotBlank)?.let {
                                    Text(it, color = Web.sideText, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                                }
                                if (ch.id in drafts) Text("✎", color = Web.sideText, modifier = Modifier.semantics { contentDescription = "Draft" })
                                if (n > 0) Badge { Text(if (n >= 50) "50+" else n.toString()) }
                            }
                            Box {
                                QuietButton({ menu = ch.id }, modifier = Modifier.width(24.dp).semantics { contentDescription = ch.label + " menu" },
                                    contentPadding = PaddingValues(0.dp)) { Text("⋯", color = Web.sideText) }
                                WebMenu(menu == ch.id, { menu = "" }) {
                                    ChannelMenu(ch, prefs, n > 0, { menu = "" }) { onAction(ch, it) }
                                    if (prefs.sort == "manual") {
                                        val index = group.channels.indexOf(ch)
                                        WebMenuItem({ Text("Move up") }, {
                                            menu = ""; update(prefs.moving(ch.id, group.id, group.channels[index - 1].id))
                                        }, enabled = index > 0)
                                        WebMenuItem({ Text("Move down") }, {
                                            menu = ""; update(prefs.moving(ch.id, group.id, group.channels.getOrNull(index + 2)?.id))
                                        }, enabled = index < group.channels.lastIndex)
                                    }
                                }
                            }
                        }
                    }
                }
                if (group.id == "channels" && !folded && !unreads && search.isEmpty()) item {
                    Column(Modifier.padding(start = 12.dp)) {
                        QuietButton(onNewChannel) { Text("＋  Add channel", color = Web.sideText, style = MaterialTheme.typography.bodyMedium) }
                        QuietButton(onBrowse) { Text("⌕  Browse channels", color = Web.sideText, style = MaterialTheme.typography.bodyMedium) }
                    }
                }
            }
            if (!unreads && (meetings.isNotEmpty() || admin)) {
                val folded = "meetings" in prefs.collapsed
                item {
                    Row(Modifier.padding(start = 10.dp, top = 8.dp).height(Web.rowHeight), verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f).fillMaxHeight()
                            .clickable { update(prefs.copy(collapsed = prefs.collapsed.toggle("meetings"))) },
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            WebIcon(if (folded) "M9 6l6 6-6 6" else "M6 9l6 6 6-6", Web.sideText, Modifier.size(12.dp))
                            SideSectionTitle("Meetings")
                        }
                        if (search.isEmpty()) QuietButton(onNewMeeting, Modifier.semantics { contentDescription = "Start a meeting" }) {
                            Text("+", color = Web.sideText)
                        }
                    }
                }
                if (!folded) {
                    if (admin && "Demo meeting".contains(search, ignoreCase = true)) item(key = "meeting-demo") {
                        QuietButton({ onMeeting("demo") }, Modifier.padding(start = 12.dp)) {
                            Text("◷  Demo meeting", color = Web.sideText, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    items(meetings.filter { it.topic.contains(search, ignoreCase = true) }.take(8), key = { "meeting-" + it.id }) { m ->
                        QuietButton({ onMeeting(m.id) }, Modifier.padding(start = 12.dp)) {
                            Text((if (m.state in setOf("running", "closing")) "●  " else "◷  ") + m.topic,
                                Modifier.weight(1f, fill = false), color = Web.sideText,
                                style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (m.state == "paused") Text("  paused", color = Web.sideText, style = webText(11))
                        }
                    }
                }
            }
        }
        dragging?.let { Text("Move " + it.label, Modifier.padding(8.dp), color = Color.White) }
    }
}

@Composable
private fun SideHeaderIcon(label: String, path: String, click: () -> Unit) {
    val circle = androidx.compose.foundation.shape.CircleShape
    Box(Modifier.size(28.dp).border(Web.stroke, Web.sideText, circle)
        .semantics { contentDescription = label }.clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = click),
        contentAlignment = Alignment.Center) {
        WebIcon(path, Color.White, Modifier.size(13.dp))
    }
}

@Composable
private fun SideSectionTitle(title: String) {
    Text(title.uppercase(Locale.ROOT), color = Web.sideText,
        style = webText(12, FontWeight.SemiBold).copy(letterSpacing = .6.sp))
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
            WebField(query, { query = it }, placeholder = { Text("Search channels") }, singleLine = true)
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
                        QuietButton({ view(ch) }) { Text("View") }
                        if (archived) QuietButton({ unarchive(ch) }) { Text("Unarchive") }
                        else if (ch.id in left) QuietButton({ join(ch) }) { Text("Join") }
                    }
                }
            }
        }
    }, confirmButton = { QuietButton(close) { Text("Close") } })
}
