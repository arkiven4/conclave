package dev.conclave

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.graphics.Rect
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okio.buffer
import okio.source
import org.json.JSONObject

sealed interface WorkspaceLogo {
    data object Initials : WorkspaceLogo
    data class Icon(val icon: String, val color: String) : WorkspaceLogo
    data class Image(val hash: String) : WorkspaceLogo
    data class Upload(val data: String) : WorkspaceLogo
}

private val logoIcons = mapOf(
    "code" to ("Code" to "M8 6 2 12l6 6m8-12 6 6-6 6m-2-14-4 16"),
    "flask" to ("Flask" to "M9 3h6m-5 0v7l-6 8a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3l-6-8V3M7 15h10"),
    "gamepad" to ("Gamepad" to "M7 7h10c2 0 3 2 4 5l1 4c0 3-3 4-5 1l-2-2H9l-2 2c-2 3-5 2-5-1l1-4c1-3 2-5 4-5Zm0 3v4m-2-2h4m7-1h.1m2 2h.1"),
    "rocket" to ("Rocket" to "M9 15 6 12c3-5 8-8 14-8 0 6-3 11-8 14l-3-3Zm-3-3H3l-1 5 5-1m5 2v3l-5 1 1-5m5-6a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z"),
    "chart" to ("Chart" to "M4 4v16h16M8 16v-4m5 4V8m5 8V5"),
    "book" to ("Book" to "M12 6C9 4 6 4 3 5v13c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1Zm0 0v13M6 9h3m6 0h3"),
    "brain" to ("Brain" to "M12 6c0-4-6-4-6 1-4 1-5 6-2 8-1 4 4 7 6 4 1 2 2 1 2-1V6Zm0 0c0-4 6-4 6 1 4 1 5 6 2 8 1 4-4 7-6 4-1 2-2 1-2-1M6 7l2 2m10-2-2 2m-12 6c2 0 3-1 3-3m13 3c-2 0-3-1-3-3"),
    "leaf" to ("Leaf" to "M4 20 16 8M7 17C1 10 9 5 20 4c-1 11-6 19-13 13Z"),
    "globe" to ("Globe" to "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18m-9-9c-5 4-5 14 0 18 5-4 5-14 0-18Z"),
    "camera" to ("Camera" to "M4 7h4l2-3h4l2 3h4a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Zm11 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z"),
    "music" to ("Music note" to "M9 17V6l11-2v11M9 9l11-2M9 17c0 3-5 4-5 1s5-4 5-1Zm11-2c0 3-5 4-5 1s5-4 5-1Z"),
    "bag" to ("Shopping bag" to "M5 8h14l1 12H4L5 8Zm4 2V6a3 3 0 0 1 6 0v4"),
    "wrench" to ("Wrench" to "M15 4c-4-1-7 3-5 7l-6 6a2 2 0 0 0 3 3l6-6c4 2 8-1 7-5l-3 3-4-4 2-4Z"),
    "paw" to ("Paw" to "M8 12c-2 2-5 4-3 7 1 2 5 0 7 0s6 2 7 0c2-3-1-5-3-7-2-2-6-2-8 0Zm-2-3c-2 1-4-2-2-3s4 2 2 3Zm4-2c-2 0-3-4-1-4s3 4 1 4Zm4 0c-2 0-1-4 1-4s1 4-1 4Zm4 2c-2-1 0-4 2-3s0 4-2 3Z"),
    "star" to ("Star" to "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"),
)
private val logoColors = mapOf(
    "teal" to "Teal", "blue" to "Blue", "green" to "Green", "red" to "Red", "amber" to "Amber", "slate" to "Slate",
)
private val logoHash = Regex("[a-f0-9]{64}")
private const val maxLogoBytes = 512 * 1024
private const val logoImageError = "Choose a PNG, JPEG or WebP image up to 512 KB."

internal fun parseWorkspaceLogo(kind: String?, icon: String?, color: String?, hash: String?): WorkspaceLogo = when {
    kind == "icon" && icon != null && icon in logoIcons && color != null && color in logoColors ->
        WorkspaceLogo.Icon(icon, color)
    kind == "image" && hash != null && logoHash.matches(hash) -> WorkspaceLogo.Image(hash)
    else -> WorkspaceLogo.Initials
}

internal fun WorkspaceLogo.input(): JSONObject = when (this) {
    WorkspaceLogo.Initials -> json("kind" to "initials")
    is WorkspaceLogo.Icon -> json("kind" to "icon", "icon" to icon, "color" to color)
    is WorkspaceLogo.Upload -> json("kind" to "image", "data" to data)
    is WorkspaceLogo.Image -> error("An existing image has no upload data")
}

private fun logoColor(color: String) = when (color) {
    "blue" -> Web.working
    "green" -> Web.ok
    "red" -> Web.error
    "amber" -> Web.brand
    "slate" -> Web.chrome
    else -> Web.accent
}

private val logoVectors by lazy {
    logoIcons.mapValues { (name, icon) ->
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
            addPath(PathParser().parsePathString(icon.second).toNodes(), stroke = SolidColor(Color.White),
                strokeLineWidth = 1.7f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }.build()
    }
}

@Composable
internal fun WorkspaceLogoTile(api: Api, ws: Workspace, size: Dp = 40.dp, rail: Boolean = false, active: Boolean = false) {
    val logo = ws.logo
    val icon = logo as? WorkspaceLogo.Icon
    val bitmap = when (logo) {
        is WorkspaceLogo.Image -> {
            val path = "api/workspaces/${enc(ws.id)}/logo/${logo.hash}"
            val cacheKey = "${api.baseUrl}/$path"
            key(api, cacheKey) {
                val cached = api.avatars.get(cacheKey)
                produceState(cached) {
                    if (cached == null) {
                        try {
                            val bytes = api.asset(path, maxLogoBytes)
                            value = withContext(Dispatchers.Default) { scaledBitmap(bytes, 128) }
                                .also { api.avatars.put(cacheKey, it) }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            // Keep the workspace identifiable when its image is unavailable.
                        }
                    }
                }.value
            }
        }
        is WorkspaceLogo.Upload -> remember(logo) {
            val bytes = Base64.getDecoder().decode(logo.data)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }
        else -> null
    }
    val first = ws.name.trim().ifEmpty { "?" }.take(1).uppercase()
    val background = if (icon != null) logoColor(icon.color)
        else if (rail) Color.White.copy(alpha = .16f) else Web.accent
    val shape = if (rail) Web.panel else Web.control
    Box(Modifier.size(size).alpha(if (rail && !active) .64f else 1f)
        .clip(shape).background(background).clearAndSetSemantics {},
        contentAlignment = Alignment.Center) {
        when {
            icon != null -> logoVectors[icon.icon]?.let {
                Icon(it, null, Modifier.size(size * .6f), tint = if (icon.color == "amber") Web.chrome else Color.White)
            }
            bitmap != null -> Image(bitmap.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else -> Text(if (rail) first + ws.name.trim().drop(1).take(1).lowercase() else first,
                color = Color.White, style = webText(if (rail) 15 else if (size < 40.dp) 13 else 18,
                    if (rail) FontWeight.SemiBold else FontWeight.Bold))
        }
    }
}

private fun resizeLogo(context: android.content.Context, uri: Uri): WorkspaceLogo.Upload {
    val bytes = requireNotNull(context.contentResolver.openInputStream(uri)).source().buffer().use {
        require(!it.request((maxLogoBytes + 1).toLong()))
        it.readByteArray()
    }
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
        require(info.mimeType in setOf("image/png", "image/jpeg", "image/webp"))
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val longest = maxOf(info.size.width, info.size.height)
        decoder.setTargetSampleSize(maxOf(1, longest / 256))
    }
    val side = minOf(bitmap.width, bitmap.height)
    val left = (bitmap.width - side) / 2
    val top = (bitmap.height - side) / 2
    val square = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
    Canvas(square).drawBitmap(bitmap, Rect(left, top, left + side, top + side), Rect(0, 0, 128, 128),
        Paint(Paint.FILTER_BITMAP_FLAG))
    val out = ByteArrayOutputStream()
    check(square.compress(Bitmap.CompressFormat.PNG, 100, out))
    return WorkspaceLogo.Upload(Base64.getEncoder().encodeToString(out.toByteArray()))
}

@Composable
internal fun WorkspaceLogoPicker(api: Api, ws: Workspace, busy: Boolean, onBusy: (Boolean) -> Unit,
                                 onChange: (WorkspaceLogo) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var error by remember { mutableStateOf(false) }
    fun select(logo: WorkspaceLogo) {
        error = false
        onChange(logo)
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null && !busy) {
            onBusy(true)
            error = false
            scope.launch {
                try {
                    select(withContext(Dispatchers.IO) { resizeLogo(context, uri) })
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    error = true
                } finally {
                    onBusy(false)
                }
            }
        }
    }
    val icon = ws.logo as? WorkspaceLogo.Icon
    val color = icon?.color ?: "teal"
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Workspace logo", style = MaterialTheme.typography.titleMedium)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.Center) {
            WorkspaceLogoTile(api, ws)
            OutlineButton({ picker.launch(arrayOf("image/png", "image/jpeg", "image/webp")) }, enabled = !busy) {
                Text("Upload image")
            }
            OutlineButton({ select(WorkspaceLogo.Initials) }, enabled = !busy && ws.logo != WorkspaceLogo.Initials) {
                Text("Use initials")
            }
        }
        if (error) ErrorBanner(logoImageError)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            logoIcons.forEach { (id, artwork) ->
                LogoOption(artwork.first, icon?.icon == id, !busy, { select(WorkspaceLogo.Icon(id, color)) }) {
                    WorkspaceLogoTile(api, ws.copy(logo = WorkspaceLogo.Icon(id, color)))
                }
            }
        }
        if (icon != null) FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            logoColors.forEach { (id, label) ->
                LogoOption(label, id == color, !busy, { select(icon.copy(color = id)) }) {
                    Box(Modifier.size(24.dp).background(logoColor(id), Web.control))
                }
            }
        }
    }
}

@Composable
private fun LogoOption(label: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit,
                       content: @Composable () -> Unit) {
    Box(Modifier.size(48.dp).then(if (selected) Modifier.border(2.dp, Web.accent, Web.control) else Modifier)
        .semantics { contentDescription = label }.selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onClick),
        contentAlignment = Alignment.Center) { content() }
}
