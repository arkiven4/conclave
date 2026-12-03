package dev.conclave

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
internal fun MeetingGallery(
    order: List<String>, strip: Boolean, focus: Boolean, modifier: Modifier, visible: (List<String>) -> Unit,
    tile: @Composable (String, Boolean, Modifier) -> Unit,
) {
    if (order.isEmpty()) {
        SideEffect { visible(emptyList()) }
        return
    }
    val visibility by rememberUpdatedState(visible)
    BoxWithConstraints(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val gap = 16.dp
        val mainId = order.first().takeIf { focus && !strip }
        if (strip || focus) {
            val list = rememberLazyListState()
            val rowIds = if (mainId == null) order else order.drop(1)
            val largeHeight = (maxHeight - if (rowIds.isEmpty()) 0.dp else 132.dp).coerceIn(0.dp, 460.dp)
            LaunchedEffect(list, mainId, rowIds, largeHeight > 0.dp) {
                snapshotFlow { list.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String } }.collect { ids ->
                    visibility(listOfNotNull(mainId?.takeIf { largeHeight > 0.dp }) + ids.filter { it in rowIds })
                }
            }
            Column(Modifier.fillMaxWidth().then(if (focus && !strip) Modifier.fillMaxHeight() else Modifier),
                verticalArrangement = Arrangement.spacedBy(gap)) {
                if (mainId != null && largeHeight > 0.dp) key(mainId) {
                    tile(mainId, false, Modifier.fillMaxWidth().height(largeHeight))
                }
                LazyRow(state = list, horizontalArrangement = Arrangement.spacedBy(gap)) {
                    items(rowIds, key = { it }) { id ->
                        val width = if (strip) 200.dp else 170.dp
                        tile(id, true, Modifier.width(width).aspectRatio(if (strip) 16f / 10f else 16f / 11f))
                    }
                }
            }
        } else {
            val density = LocalDensity.current
            val (availableWidth, availableHeight, gapPx) = with(density) {
                Triple(maxWidth.roundToPx(), maxHeight.roundToPx(), gap.roundToPx())
            }
            val width = galleryFit(order.size, availableWidth.toDouble(), availableHeight.toDouble(), gapPx.toDouble(), 4.0 / 3)
            SideEffect { visible(if (width > 0) order else emptyList()) }
            if (width == 0) return@BoxWithConstraints
            val columns = ((availableWidth + gapPx) / (width + gapPx)).coerceIn(1, order.size)
            val tileWidth = with(density) { width.toDp() }
            Column(verticalArrangement = Arrangement.spacedBy(gap), horizontalAlignment = Alignment.CenterHorizontally) {
                order.chunked(columns).forEach { row ->
                    Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                        row.forEach { id -> key(id) { tile(id, false, Modifier.width(tileWidth).aspectRatio(4f / 3f)) } }
                    }
                }
            }
        }
    }
}

@Composable
internal fun MeetingTile(
    api: Api, id: String, agent: Agent?, status: TileStatus, compact: Boolean, demo: Boolean, moderator: Boolean,
    highlighted: Boolean, shared: Boolean, frame: Bitmap?, speech: String?, activity: String,
    modifier: Modifier, pinned: Boolean, replaying: Boolean, terminal: Boolean, ended: Boolean,
    onPin: () -> Unit, onActivity: () -> Unit, onTerminal: () -> Unit, onNote: () -> Unit,
) = BoxWithConstraints(modifier) {
    val name = agent?.name ?: id
    val shape = RoundedCornerShape(12.dp)
    val narrow = compact || maxWidth < 240.dp
    val tiny = maxWidth < 130.dp || maxHeight < 85.dp
    val accent = when {
        highlighted -> Web.ok
        shared -> Web.working
        else -> Color.Transparent
    }
    val mood = status.mood
    val badge = when (mood) {
        TileMood.Speaking -> Web.ok
        TileMood.Working -> Web.working
        TileMood.Needs -> Web.brand
        TileMood.Offline -> Web.error
        else -> if (frame != null) Color.Black.copy(alpha = .6f) else Color.White.copy(alpha = .18f)
    }
    val avatarSize = minOf(if (narrow) 52.dp else 96.dp, maxHeight / 2)
    Box(Modifier.matchParentSize().shadow(4.dp, shape).clip(shape).background(Web.side)
        .then(if (replaying) Modifier else Modifier.clickable(onClickLabel = "Activity for $name", onClick = onActivity))) {
        if (frame != null) Image(frame.asImageBitmap(), null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
        else {
            OfficeImage(api, agent?.background ?: defaultOffice(id), Modifier.matchParentSize())
            Box(Modifier.matchParentSize().background(Brush.verticalGradient(
                0f to Web.side.copy(alpha = .25f), .55f to Web.side.copy(alpha = .55f), 1f to Web.side.copy(alpha = .92f))))
            Column(Modifier.align(Alignment.Center).padding(bottom = if (tiny) 0.dp else 18.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Box {
                    ChatAvatar(api, id, name, "agent", agent?.avatar.orEmpty(), avatarSize,
                        imagePath = if (demo) "conclave/character/demo-$id.svg" else null)
                    if (!tiny) when {
                        mood == TileMood.Needs -> Box(Modifier.align(Alignment.TopEnd).size(26.dp).background(Web.brand, CircleShape),
                            contentAlignment = Alignment.Center) { Text("!", color = Web.side, fontWeight = FontWeight.Bold) }
                        speech != null -> Row(Modifier.align(Alignment.BottomCenter).background(Web.ok, CircleShape).padding(4.dp),
                            verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                            listOf(6, 11, 8, 10).forEach { h -> Box(Modifier.size(3.dp, h.dp).background(Color.White, Web.row)) }
                        }
                        mood == TileMood.Working && activity.isNotEmpty() ->
                            Row(Modifier.align(Alignment.TopEnd).background(Color.White, Web.panel).padding(5.dp),
                                horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                                repeat(3) { Box(Modifier.size(if (compact) 4.dp else 6.dp).background(Web.working, CircleShape)) }
                            }
                        else -> Unit
                    }
                }
                if (!narrow && speech == null && agent?.role?.isNotBlank() == true)
                    Text(agent.role, color = Color.White.copy(alpha = .85f), style = webText(13),
                        fontStyle = FontStyle.Italic, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        if (!tiny) {
            Row(Modifier.align(Alignment.TopStart).padding(6.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                TileAction("Spotlight $name", MeetingIcon.Pin, onPin, checked = pinned)
                if (!replaying) TileAction(
                    if (shared) "Hide terminal of $name" else "Show terminal of $name",
                    MeetingIcon.Terminal, onTerminal, enabled = terminal, checked = shared)
                if (!ended) TileAction("Private message to $name", MeetingIcon.Note, onNote)
            }
        }
        if (!demo && !narrow) {
            val host = agent?.host.takeUnless { it.isNullOrBlank() || it == "local" } ?: "this computer"
            val label = listOfNotNull(agent?.cli?.ifBlank { null }, host).joinToString(" · ")
            Text(label, Modifier.align(Alignment.TopEnd).padding(top = 9.dp, end = 10.dp)
                .background(Color.Black.copy(alpha = if (frame != null) .45f else 0f), Web.row).padding(3.dp),
                color = Color.White.copy(alpha = .85f), style = webText(12), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (!replaying && mood == TileMood.Waiting && !tiny) {
            Text(mood.thought, Modifier.align(Alignment.CenterEnd).padding(end = 8.dp)
                .background(Color.White, CircleShape).padding(4.dp), style = webText(13))
        }
        if (speech != null && !narrow) Text(speech, Modifier.align(Alignment.TopCenter).padding(top = 42.dp).fillMaxWidth(.84f)
            .background(Color.White, Web.panel).padding(8.dp), color = Web.text, style = webText(13),
            maxLines = 3, overflow = TextOverflow.Ellipsis)
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(if (narrow) 6.dp else 10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp)) {
            if (!narrow && activity.isNotBlank()) Text(activity,
                Modifier.background(Color.Black.copy(alpha = .55f), Web.row).padding(horizontal = 6.dp, vertical = 3.dp),
                color = Color.White, style = webText(12), maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(name, Modifier.weight(1f, fill = false).background(Color.Black.copy(alpha = .35f), Web.row)
                    .padding(horizontal = if (narrow) 4.dp else 10.dp, vertical = 3.dp),
                    color = Color.White, style = webText(if (narrow) 13 else 15, FontWeight.SemiBold), maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
                if (moderator && !narrow) Text("moderator", Modifier.background(Web.brand, CircleShape).padding(horizontal = 6.dp),
                    color = Web.side, style = webText(11, FontWeight.SemiBold))
                if (!tiny) {
                    Spacer(Modifier.weight(1f))
                    Text(status.label, Modifier.weight(if (narrow) 1f else 2f, fill = false).background(badge, CircleShape)
                        .padding(horizontal = if (narrow) 5.dp else 10.dp, vertical = 3.dp),
                        color = if (mood == TileMood.Needs) Web.side else Color.White,
                        style = webText(if (narrow) 11 else 12, FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (accent != Color.Transparent) Box(Modifier.matchParentSize().border(2.dp, accent, shape))
    }
}

@Composable
private fun TileAction(label: String, icon: String, onClick: () -> Unit, enabled: Boolean = true, checked: Boolean = false) {
    Box(Modifier.size(36.dp).clip(Web.row).background(if (checked) Web.accent else Color.Black.copy(alpha = .5f))
        .semantics { contentDescription = label; selected = checked }
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        WebIcon(icon, Color.White.copy(alpha = if (enabled) 1f else .42f), Modifier.size(16.dp))
    }
}
