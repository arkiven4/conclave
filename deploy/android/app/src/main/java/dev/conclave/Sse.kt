package dev.conclave

import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Server-sent events, line by line (the text/event-stream format). Pure, so it is unit tested. */
class SseParser(private val onEvent: (name: String, data: String) -> Unit) {
    private var name = ""
    private val data = StringBuilder()

    fun line(raw: String) {
        val l = raw.removeSuffix("\r")
        when {
            l.isEmpty() -> {
                if (data.isNotEmpty()) onEvent(name.ifEmpty { "message" }, data.toString())
                name = ""
                data.clear()
            }
            l.startsWith(":") -> Unit // comment / padding
            l.startsWith("event:") -> name = l.substring(6).trim()
            l.startsWith("data:") -> {
                if (data.isNotEmpty()) data.append('\n')
                data.append(l.substring(5).removePrefix(" "))
            }
        }
    }
}

interface SseListener {
    /** Called on the main thread. */
    fun onEvent(name: String, data: String)
    fun onState(live: Boolean) {}
    fun onUnauthorized() {}
}

/** One reconnecting SSE connection (3 s after a drop, like the web UI). Callbacks run on the main thread. */
class EventStream(http: OkHttpClient, private val request: Request, private val listener: SseListener) {
    private val client = http.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var call: Call? = null
    @Volatile private var closed = false

    init { connect() }

    private fun connect() {
        if (closed) return
        val c = client.newCall(request)
        call = c
        c.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = retry()

            override fun onResponse(call: Call, response: Response) {
                response.use { res ->
                    if (res.code == 401) return main.post { if (!closed) listener.onUnauthorized() }.let { }
                    if (!res.isSuccessful) return retry()
                    main.post { if (!closed) listener.onState(true) }
                    val parser = SseParser { n, d -> main.post { if (!closed) listener.onEvent(n, d) } }
                    runCatching {
                        val src = res.body.source()
                        while (!closed) parser.line(src.readUtf8Line() ?: break)
                    }
                }
                retry()
            }
        })
    }

    private fun retry() {
        if (closed) return
        main.post { if (!closed) listener.onState(false) }
        main.postDelayed({ connect() }, 3000)
    }

    fun close() {
        closed = true
        main.removeCallbacksAndMessages(null)
        call?.cancel()
    }
}

/** The app's one event stream, fanned out to whichever screen is open. Only Conclave events are kept. */
class Live {
    var generation by androidx.compose.runtime.mutableIntStateOf(0)
        private set

    fun connected() { generation++ }

    val events = kotlinx.coroutines.flow.MutableSharedFlow<Pair<String, org.json.JSONObject>>(extraBufferCapacity = 256)

    fun accept(name: String, data: String) {
        if (name in KEPT) runCatching { org.json.JSONObject(data) }.onSuccess { events.tryEmit(name to it) }
    }

    companion object {
        val KEPT = setOf("chat:message", "chat:read", "agent:meeting", "agent:meetingReaction", "agent:meetingActivity", "agent:task")
    }
}
