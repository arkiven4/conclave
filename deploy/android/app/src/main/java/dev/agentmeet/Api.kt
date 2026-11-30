package dev.agentmeet

import android.content.SharedPreferences
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Credentials
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

data class SessionInfo(
    val id: String,
    val name: String,
    val mode: String,
    val status: String,
    val isWorking: Boolean,
    val workingDir: String,
)

/** The stored device token was rejected (expired, revoked, or the password changed). */
class Unauthorized : Exception("Signed out: the device token expired or was revoked")

/**
 * Client for the Codeman fork's API. Signs in once with the password, then uses the
 * 30-day device token (`Authorization: Bearer cmdt_…`) for REST and the terminal WebSocket.
 * The token lives in app-private prefs; allowBackup=false keeps it out of backups.
 */
class Api(private val prefs: SharedPreferences) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS) // server terminates sockets silent for 40 s
        .build()

    val baseUrl: String get() = prefs.getString("url", "") ?: ""
    private val token: String? get() = prefs.getString("token", null)
    val loggedIn: Boolean get() = token != null && baseUrl.isNotEmpty()

    /** Stable per-install client id: the server lets the same cid reclaim its socket slot. */
    private val clientId: String by lazy {
        prefs.getString("cid", null) ?: UUID.randomUUID().toString().also { prefs.edit().putString("cid", it).apply() }
    }

    suspend fun login(url: String, user: String, password: String) = withContext(Dispatchers.IO) {
        val base = url.trim().trimEnd('/')
        require(base.startsWith("http://") || base.startsWith("https://")) { "URL must start with http:// or https://" }
        val body = JSONObject().put("label", "android-${Build.MODEL}").toString().toRequestBody(JSON)
        val req = Request.Builder().url("$base/api/auth/device-tokens")
            .header("Authorization", Credentials.basic(user, password))
            .post(body).build()
        http.newCall(req).execute().use { res ->
            if (res.code == 401) error("Wrong username or password")
            if (!res.isSuccessful) error("Login failed: HTTP ${res.code}")
            val data = JSONObject(res.body.string()).getJSONObject("data")
            prefs.edit()
                .putString("url", base)
                .putString("token", data.getString("token"))
                .putString("tokenId", data.getString("id"))
                .putLong("expiresAt", data.getLong("expiresAt"))
                .apply()
        }
    }

    /** Revoke this device's token on the server (best effort), then forget it locally. */
    suspend fun logout() = withContext(Dispatchers.IO) {
        val id = prefs.getString("tokenId", null)
        if (id != null && loggedIn) {
            runCatching { call(Request.Builder().url("$baseUrl/api/auth/device-tokens/$id").delete()) }
        }
        forget()
    }

    fun forget() {
        prefs.edit().remove("token").remove("tokenId").remove("expiresAt").apply()
    }

    suspend fun sessions(): List<SessionInfo> = withContext(Dispatchers.IO) {
        val arr = JSONObject(call(Request.Builder().url("$baseUrl/api/sessions"))).getJSONArray("data")
        (0 until arr.length()).map { i ->
            val s = arr.getJSONObject(i)
            SessionInfo(
                id = s.getString("id"),
                name = s.optString("name").ifEmpty { s.getString("id").take(8) },
                mode = s.optString("mode"),
                status = s.optString("status"),
                isWorking = s.optBoolean("isWorking"),
                workingDir = s.optString("workingDir"),
            )
        }
    }

    /** Current screen + recent history of a session, as raw terminal bytes. */
    suspend fun terminalSnapshot(id: String): String = withContext(Dispatchers.IO) {
        JSONObject(call(Request.Builder().url("$baseUrl/api/sessions/$id/terminal")))
            .getJSONObject("data").optString("terminalBuffer")
    }

    /** GET a Conclave route; returns the envelope's `data` as raw JSON text. */
    suspend fun get(path: String): String = withContext(Dispatchers.IO) { dataOf(call(Request.Builder().url("$baseUrl/$path"))) }

    /** POST JSON to a Conclave route; returns `data` as raw JSON text ("null" when absent). */
    suspend fun post(path: String, body: JSONObject = JSONObject()): String = withContext(Dispatchers.IO) {
        dataOf(call(Request.Builder().url("$baseUrl/$path").post(body.toString().toRequestBody(JSON))))
    }

    /**
     * Live events. `sessions=` names a session that does not exist, so the server sends no terminal
     * output at all (the high-volume part); chat, meeting and task events still arrive.
     */
    fun openEvents(listener: SseListener): EventStream =
        EventStream(http, authed(Request.Builder().url("$baseUrl/api/events?sessions=none")).build(), listener)

    fun openTerminal(id: String, listener: WebSocketListener): WebSocket =
        http.newWebSocket(authed(Request.Builder().url("$baseUrl/ws/sessions/$id/terminal?cid=$clientId")).build(), listener)

    private fun dataOf(body: String): String = JSONObject(body).opt("data")?.toString() ?: "null"

    private fun authed(b: Request.Builder) = b.header("Authorization", "Bearer ${token.orEmpty()}")

    private fun call(b: Request.Builder): String =
        http.newCall(authed(b).build()).execute().use { res ->
            if (res.code == 401) {
                forget()
                throw Unauthorized()
            }
            val text = res.body.string()
            if (!res.isSuccessful) {
                // The server's own sentence ("Free mode: …", "Not found") beats a bare status code.
                error(runCatching { JSONObject(text).optString("error") }.getOrNull()?.ifEmpty { null } ?: "HTTP ${res.code}")
            }
            text
        }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}
