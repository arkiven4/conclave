package dev.conclave

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.w3c.dom.Element
import javax.xml.parsers.DocumentBuilderFactory

internal val avatarStyles = setOf("notionists", "lorelei", "open-peeps", "pixel-art", "thumbs", "voxel-bot")
private val stillHash = Regex("[a-f0-9]{64}")
private val avatarLoads = Semaphore(4)
private val numberPattern = Regex("""[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?""")
private val transformPattern = Regex("""([a-zA-Z]+)\(([^)]*)\)""")

internal fun avatarPath(id: String, name: String, choice: String): String {
    val style = choice.substringBefore(':')
    val seed = choice.substringAfter(':', "")
    if (style == "character" && stillHash.matches(seed)) return "api/agents/" + enc(id) + "/character/still/$seed.webp"
    return if (style in avatarStyles && ':' in choice) "api/conclave/avatar?style=$style&seed=" + enc(seed)
        else "api/conclave/avatar?style=notionists&seed=" + enc(name)
}

@Composable
internal fun ChatAvatar(api: Api, id: String, name: String, kind: String, avatar: String = "", size: Dp = 32.dp, shape: Shape = CircleShape, imagePath: String? = null) {
    val path = imagePath ?: if (kind == "agent") avatarPath(id, name, avatar) else null
    val key = api.baseUrl + "/" + path
    val pixel = path?.let { api.avatars.get(key) }
    var bitmap by remember(key) { mutableStateOf(pixel) }
    LaunchedEffect(key) {
        if (path != null && bitmap == null) {
            try {
                bitmap = avatarLoads.withPermit {
                    api.avatars.get(key) ?: run {
                        val bytes = api.asset(path, 1024 * 1024)
                        withContext(Dispatchers.Default) {
                            if (path.endsWith(".webp")) scaledBitmap(bytes, 192) else drawAvatar(bytes)
                        }.also { api.avatars.put(key, it) }
                    }
                }
            } catch (err: kotlinx.coroutines.CancellationException) {
                throw err
            } catch (_: Exception) {
                // Keep the author identifiable when the artwork is unavailable.
            }
        }
    }
    val current = bitmap
    if (current != null) Image(current.asImageBitmap(), null, Modifier.size(size).clip(shape))
    else Box(Modifier.size(size).background(if (kind == "system") Web.error else Web.borderStrong, shape),
        contentAlignment = Alignment.Center) {
        Text(if (kind == "system") "!" else name.ifBlank { "?" }.take(1).uppercase(),
            color = if (kind == "system") androidx.compose.ui.graphics.Color.White else Web.text,
            style = webText((size.value / 2.4f).toInt(), androidx.compose.ui.text.font.FontWeight.SemiBold))
    }
}

@Composable
internal fun ReplyAvatars(api: Api, agents: List<Agent>, message: Message) {
    message.replyPeople.take(5).forEach {
        ChatAvatar(api, it.id, it.name, it.kind, agents.find { agent -> agent.id == it.id }?.avatar.orEmpty(), 18.dp)
    }
}

private fun String.numbers() = numberPattern.findAll(this).map { it.value.toFloat() }.toList()

private fun Element.children(): List<Element> = (0 until childNodes.length).mapNotNull { childNodes.item(it) as? Element }

private fun Element.shape(): Path? {
    fun f(name: String, fallback: Float = 0f) = getAttribute(name).toFloatOrNull() ?: fallback
    return when (tagName) {
        "path" -> PathParser().parsePathString(getAttribute("d")).toPath().asAndroidPath().apply {
            if (getAttribute("fill-rule") == "evenodd" || getAttribute("clip-rule") == "evenodd") fillType = Path.FillType.EVEN_ODD
        }
        "rect" -> Path().apply {
            val bounds = RectF(f("x"), f("y"), f("x") + f("width"), f("y") + f("height"))
            val rx = f("rx", f("ry"))
            addRoundRect(bounds, rx, f("ry", rx), Path.Direction.CW)
        }
        "ellipse" -> Path().apply {
            val cx = f("cx")
            val cy = f("cy")
            addOval(cx - f("rx"), cy - f("ry"), cx + f("rx"), cy + f("ry"), Path.Direction.CW)
        }
        "circle" -> Path().apply { addCircle(f("cx"), f("cy"), f("r"), Path.Direction.CW) }
        else -> null
    }
}

private fun Canvas.svgTransform(value: String) {
    for (match in transformPattern.findAll(value)) {
        val n = match.groupValues[2].numbers()
        when (match.groupValues[1]) {
            "translate" -> if (n.isNotEmpty()) translate(n[0], n.getOrElse(1) { 0f })
            "scale" -> if (n.isNotEmpty()) scale(n[0], n.getOrElse(1) { n[0] })
            "rotate" -> if (n.size == 3) rotate(n[0], n[1], n[2]) else if (n.size == 1) rotate(n[0])
            "matrix" -> if (n.size == 6) concat(Matrix().apply {
                setValues(floatArrayOf(n[0], n[2], n[4], n[1], n[3], n[5], 0f, 0f, 1f))
            })
        }
    }
}

private fun svgColor(s: String): Int? {
    if (s == "none") return null
    val expanded = when {
        s.length == 4 && s.startsWith('#') -> "#" + s.drop(1).map { "$it$it" }.joinToString("")
        s.length == 9 && s.startsWith('#') -> "#" + s.takeLast(2) + s.substring(1, 7)
        else -> s
    }
    return runCatching { Color.parseColor(expanded) }.getOrNull()
}

// shortcut: handles the shapes and local references emitted by the vendored avatar styles, extend when those styles add SVG features.
private fun drawAvatar(bytes: ByteArray): Bitmap {
    val xml = bytes.toString(Charsets.UTF_8)
    require(!xml.contains("<!DOCTYPE"))
    val input = org.xml.sax.InputSource(java.io.StringReader(xml))
    val svg = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(input).documentElement
    val bounds = svg.getAttribute("viewBox").numbers()
    require(svg.tagName == "svg" && bounds.size == 4 && bounds[2] > 0 && bounds[3] > 0)
    val ids = mutableMapOf<String, Element>()
    val all = svg.getElementsByTagName("*")
    for (i in 0 until all.length) {
        val el = all.item(i) as Element
        if (el.hasAttribute("id")) ids[el.getAttribute("id")] = el
    }
    val bitmap = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.scale(128f / bounds[2], 128f / bounds[3])
    canvas.translate(-bounds[0], -bounds[1])
    val paint = Paint(if (svg.getAttribute("shape-rendering") == "crispEdges") 0 else Paint.ANTI_ALIAS_FLAG)
    val maskPaint = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN) }
    val luminance = Paint().apply {
        colorFilter = ColorMatrixColorFilter(floatArrayOf(
            0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, .2126f, .7152f, .0722f, 0f, 0f,
        ))
    }
    fun ref(s: String) = ids[s.removePrefix("url(").removeSuffix(")").removePrefix("#")]

    fun draw(el: Element, inherited: Map<String, String>, depth: Int) {
        if (depth > 24 || el.tagName !in setOf("svg", "g", "use", "path", "rect", "ellipse", "circle", "mask", "clipPath")) return
        canvas.save()
        canvas.svgTransform(el.getAttribute("transform"))
        ref(el.getAttribute("clip-path"))?.let { clip ->
            val path = Path()
            clip.children().mapNotNull { it.shape() }.forEach { path.addPath(it) }
            if (!path.isEmpty) canvas.clipPath(path)
        }
        val mask = ref(el.getAttribute("mask"))
        if (mask != null) canvas.saveLayer(null, null)
        val style = inherited.toMutableMap()
        listOf("fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity", "stroke-linecap", "stroke-linejoin").forEach {
            if (el.hasAttribute(it)) style[it] = el.getAttribute(it)
        }
        el.getAttribute("style").split(';').forEach {
            if (':' in it) style[it.substringBefore(':').trim()] = it.substringAfter(':').trim()
        }
        val opacity = el.getAttribute("opacity").toFloatOrNull() ?: 1f
        if (opacity < 1f) canvas.saveLayerAlpha(null, (opacity.coerceIn(0f, 1f) * 255).toInt())
        val shape = el.shape()
        if (shape != null) {
            fun drawColor(key: String, fallback: String, mode: Paint.Style) {
                val color = svgColor(style[key] ?: fallback) ?: return
                paint.color = color
                paint.alpha = (Color.alpha(color) * (style["$key-opacity"]?.toFloatOrNull() ?: 1f).coerceIn(0f, 1f)).toInt()
                paint.style = mode
                canvas.drawPath(shape, paint)
            }
            drawColor("fill", "black", Paint.Style.FILL)
            paint.strokeWidth = style["stroke-width"]?.toFloatOrNull() ?: 1f
            paint.strokeCap = when (style["stroke-linecap"]) { "round" -> Paint.Cap.ROUND; "square" -> Paint.Cap.SQUARE; else -> Paint.Cap.BUTT }
            paint.strokeJoin = when (style["stroke-linejoin"]) { "round" -> Paint.Join.ROUND; "bevel" -> Paint.Join.BEVEL; else -> Paint.Join.MITER }
            drawColor("stroke", "none", Paint.Style.STROKE)
        } else if (el.tagName == "use") {
            ref(el.getAttribute("href"))?.let { draw(it, style, depth + 1) }
        } else el.children().forEach { draw(it, style, depth + 1) }
        if (opacity < 1f) canvas.restore()
        if (mask != null) {
            canvas.saveLayer(null, maskPaint)
            canvas.saveLayer(null, luminance)
            draw(mask, emptyMap(), depth + 1)
            canvas.restore()
            canvas.restore()
            canvas.restore()
        }
        canvas.restore()
    }
    draw(svg, emptyMap(), 0)
    return bitmap
}
