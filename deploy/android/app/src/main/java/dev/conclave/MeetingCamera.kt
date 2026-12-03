package dev.conclave

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLong

internal data class CameraImage(val revision: Long, val bitmap: Bitmap)

internal data class CameraFrame(val agentId: String, val revision: Long, val jpegOffset: Int)
private const val MAX_JPEG = 32 * 1024
private val cameraId = Regex("[a-z0-9][a-z0-9-]{0,39}")

internal fun parseCameraFrame(bytes: ByteArray): CameraFrame? {
    val idLength = bytes.firstOrNull()?.toInt()?.and(255) ?: return null
    val offset = 1 + idLength + Int.SIZE_BYTES
    if (idLength == 0 || bytes.size - offset !in 4..MAX_JPEG) return null
    val id = bytes.decodeToString(1, 1 + idLength)
    if (!cameraId.matches(id)) return null
    if (bytes[offset] != 0xff.toByte() || bytes[offset + 1] != 0xd8.toByte() ||
        bytes[bytes.lastIndex - 1] != 0xff.toByte() || bytes.last() != 0xd9.toByte()) return null
    val revision = ByteBuffer.wrap(bytes, offset - Int.SIZE_BYTES, Int.SIZE_BYTES).int.toLong() and 0xffffffffL
    return CameraFrame(id, revision, offset)
}

internal data class ReplayControl(val positionMs: Long, val playing: Boolean, val speed: Int, val revision: Long) {
    fun message() = json("type" to "replay", "positionMs" to positionMs, "playing" to playing,
        "speed" to speed, "revision" to revision).toString()
}

private data class CameraSubscription(
    val ids: List<String>, val fps: Int, val replay: ReplayControl? = null,
    val recipe: String? = null, val recipeRevision: Long = 0,
) {
    val revision get() = replay?.revision ?: recipeRevision
    fun message() = if (recipe == null) {
        json("type" to "visible", "agentIds" to JSONArray(ids), "fps" to fps).toString()
    } else {
        json("type" to "recipe", "revision" to revision, "recipe" to JSONObject(recipe), "fps" to fps).toString()
    }
}

internal class MakerPreview(val image: State<CameraImage?>, val error: State<String?>) {
    val ready = derivedStateOf { image.value != null }
}

@Composable
internal fun characterPreview(
    api: Api, id: String, enabled: Boolean, recipe: String, revision: Long, fps: Int, still: Boolean,
): MakerPreview {
    val path = "ws/agents/${enc(id)}/character/preview"
    val error = remember(path, revision, enabled) { mutableStateOf<String?>(null) }
    val frames = cameraStream(api, path, enabled, CameraSubscription(listOf(id), fps,
        recipe = recipe, recipeRevision = revision), still = still, failure = { error.value = it })
    return remember(frames, id, revision, enabled, error) {
        MakerPreview(derivedStateOf { frames[id]?.takeIf { it.revision == revision } }, error)
    }
}

private data class CameraPacket(val frame: CameraFrame, val bytes: ByteArray)

@Composable
internal fun meetingCameras(
    api: Api, id: String, enabled: Boolean, ids: List<String>, fps: Int,
    replay: ReplayControl?, currentReplay: State<ReplayControl?>,
): Map<String, CameraImage> {
    return cameraStream(api, "ws/meetings/${enc(id)}/cameras", enabled,
        CameraSubscription(ids.take(6), fps, replay), currentReplay)
}

@Composable
private fun cameraStream(
    api: Api, path: String, enabled: Boolean, desired: CameraSubscription,
    currentReplay: State<ReplayControl?>? = null, still: Boolean = false,
    failure: (String?) -> Unit = {},
): Map<String, CameraImage> {
    val frames = remember(path, still) { mutableStateMapOf<String, CameraImage>() }
    val subscription = rememberUpdatedState(desired)
    val report = rememberUpdatedState(failure)
    LaunchedEffect(api, path, enabled, still) {
        if (!enabled) return@LaunchedEffect
        val retry = longArrayOf(1000, 2000, 5000, 10000)
        var attempt = 0
        try {
            while (true) {
                val (code, stable) = cameraConnection(api, path, subscription, currentReplay, frames, still) {
                    report.value(it)
                }
                frames.clear()
                report.value("Could not show the preview.")
                if (code in setOf(401, 403, 404, 1008, 1009)) break
                if (stable) attempt = 0
                delay(retry[attempt])
                attempt = (attempt + 1).coerceAtMost(retry.lastIndex)
            }
        } finally {
            frames.clear()
        }
    }
    return if (enabled) frames else emptyMap()
}

private suspend fun cameraConnection(
    api: Api, path: String, desired: State<CameraSubscription>, currentReplay: State<ReplayControl?>?,
    frames: MutableMap<String, CameraImage>, still: Boolean, failure: (String?) -> Unit,
): Pair<Int, Boolean> = coroutineScope {
    val openedAt = AtomicLong(-1)
    val opened = CompletableDeferred<Unit>()
    val closed = CompletableDeferred<Int>()
    val wakeDecoder = Channel<Unit>(Channel.CONFLATED)
    val pending = mutableMapOf<String, CameraPacket>()
    val failures = mutableMapOf<String, Pair<Long, String>>()
    val lock = Any()
    val socket = api.openCameraStream(path, object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            openedAt.set(SystemClock.elapsedRealtime())
            opened.complete(Unit)
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (bytes.size > MAX_JPEG + 256 + Int.SIZE_BYTES) return
            val data = bytes.toByteArray()
            val frame = parseCameraFrame(data) ?: return
            synchronized(lock) {
                val sub = desired.value
                if (frame.agentId !in sub.ids || frame.revision != sub.revision) return
                if (pending.size >= 6 && frame.agentId !in pending) return
                failures.remove(frame.agentId)
                pending[frame.agentId] = CameraPacket(frame, data)
            }
            wakeDecoder.trySend(Unit)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val error = runCatching { JSONObject(text) }.getOrNull() ?: return
            if (error.optString("type") != "error") return
            synchronized(lock) {
                val sub = desired.value
                val revision = error.optLong("revision", sub.revision)
                if (revision != sub.revision) return
                val affected = error.str("agentId")?.let(::listOf) ?: sub.ids
                affected.filter { it in sub.ids }.forEach {
                    pending.remove(it)
                    failures[it] = revision to error.optString("message")
                }
            }
            wakeDecoder.trySend(Unit)
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            val retryable = code == 1008 && reason in setOf("Camera viewer limit reached", "Camera canvas limit reached",
                "Camera control rate exceeded")
            closed.complete(if (retryable) 429 else code)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            closed.complete(response?.code ?: -1)
        }
    })
    val send = launch {
        opened.await()
        var sent: CameraSubscription? = null
        snapshotFlow { desired.value }.collectLatest { sub ->
            if (sub.revision != sent?.revision) frames.clear()
            frames.keys.toList().filter { it !in sub.ids }.forEach { frames.remove(it) }
            synchronized(lock) { pending.keys.retainAll(sub.ids.toSet()) }
            if (sent != null) delay(220)
            val control = currentReplay?.value
            if (sub.replay != null && sent?.revision != sub.revision) {
                val message = if (sent == null && control != null && control.revision == sub.revision) control else sub.replay
                socket.send(message.message())
            }
            if (sent?.ids != sub.ids || sent?.fps != sub.fps || sent?.revision != sub.revision) socket.send(sub.message())
            sent = sub
        }
    }
    val decode = launch {
        var scratch: Bitmap? = null
        try {
            for (signal in wakeDecoder) {
                while (true) {
                    val packet = synchronized(lock) {
                        failures.forEach { (id, issue) ->
                            if (issue.first == desired.value.revision) {
                                frames.remove(id)
                                failure(issue.second)
                            }
                        }
                        failures.clear()
                        pending.entries.firstOrNull()?.let { pending.remove(it.key) }
                    } ?: break
                    val frame = packet.frame
                    if (still && frames[frame.agentId]?.revision == frame.revision) continue
                    val image = withContext(Dispatchers.Default) {
                        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                        val length = packet.bytes.size - frame.jpegOffset
                        BitmapFactory.decodeByteArray(packet.bytes, frame.jpegOffset, length, options)
                        if (options.outWidth !in 1..360 || options.outHeight !in 1..270 || options.outMimeType != "image/jpeg")
                            return@withContext null
                        options.inJustDecodeBounds = false
                        options.inMutable = true
                        options.inPreferredConfig = Bitmap.Config.ARGB_8888
                        options.inBitmap = scratch?.takeIf { it.allocationByteCount >= options.outWidth * options.outHeight * 4 }
                        val decoded = try {
                            BitmapFactory.decodeByteArray(packet.bytes, frame.jpegOffset, length, options)
                        } catch (_: IllegalArgumentException) {
                            options.inBitmap = null
                            BitmapFactory.decodeByteArray(packet.bytes, frame.jpegOffset, length, options)
                        } ?: return@withContext null
                        if (decoded !== scratch) scratch?.recycle()
                        scratch = decoded
                        // Compose can still be drawing the prior bitmap when the next JPEG arrives.
                        decoded.copy(Bitmap.Config.ARGB_8888, false)
                    }
                    synchronized(lock) {
                        val sub = desired.value
                        if (!closed.isCompleted && frame.revision == sub.revision && frame.agentId in sub.ids &&
                            frame.agentId !in pending && frame.agentId !in failures) {
                            if (image == null) frames.remove(frame.agentId) else {
                                frames[frame.agentId] = CameraImage(frame.revision, image)
                                failure(null)
                            }
                        } else image?.recycle()
                    }
                }
            }
        } finally {
            scratch?.recycle()
        }
    }
    try {
        val code = closed.await()
        val openedTime = openedAt.get()
        code to (openedTime >= 0 && SystemClock.elapsedRealtime() - openedTime >= 10_000)
    } finally {
        send.cancel()
        decode.cancel()
        wakeDecoder.close()
        socket.cancel()
    }
}
