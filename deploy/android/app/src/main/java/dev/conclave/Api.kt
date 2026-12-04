package dev.conclave

import android.content.SharedPreferences
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Credentials
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.TimeUnit

data class SavedAccount(
    val url: String,
    val username: String,
    val token: String,
    val tokenId: String,
    val expiresAt: Long,
)

data class SessionInfo(
    val id: String,
    val name: String,
    val mode: String,
    val status: String,
    val isWorking: Boolean,
    val workingDir: String,
    val stopped: Boolean = false,
) {
    val state: String get() = if (stopped) "stopped" else if (status == "busy" || isWorking) "working" else "idle"
}

/** The stored device token was rejected (expired, revoked, or the password changed). */
class Unauthorized : Exception("Signed out: the device token expired or was revoked")

internal class ApiFailure(message: String, val code: String?) : IllegalStateException(message)

/**
 * Client for the Conclave fork's API. Signs in once with the password, then uses the
 * 30-day device token (`Authorization: Bearer cmdt_…`) for REST and the terminal WebSocket.
 * The token lives in app-private prefs; allowBackup=false keeps it out of backups.
 */
class Api(private val prefs: SharedPreferences) {
    private val draftWrites = Mutex()
    internal val avatars = android.util.LruCache<String, android.graphics.Bitmap>(64)
    internal val linkPreviews = android.util.LruCache<String, String>(64)
    internal var notifyRevision by androidx.compose.runtime.mutableIntStateOf(0)
    internal var appearanceRevision by androidx.compose.runtime.mutableIntStateOf(0)
    internal var announcementRevision by androidx.compose.runtime.mutableIntStateOf(0)
    internal var estopRevision by androidx.compose.runtime.mutableIntStateOf(0)
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS) // server terminates sockets silent for 40 s
        .build()
    private val crypto = PayloadCrypto(http)

    val baseUrl: String get() = prefs.getString("url", "") ?: ""
    private val token: String? get() = prefs.getString("token", null)
    val loggedIn: Boolean get() = token != null && baseUrl.isNotEmpty()

    /** Stable per-install client id: the server lets the same cid reclaim its socket slot. */
    private val clientId: String by lazy {
        prefs.getString("cid", null) ?: UUID.randomUUID().toString().also { prefs.edit().putString("cid", it).apply() }
    }

    fun serverUrl(input: String): String {
        val url = input.trim().toHttpUrlOrNull()
        require(url != null && url.username.isEmpty() && url.password.isEmpty() &&
            url.query == null && url.fragment == null) { "Enter an HTTP or HTTPS server URL." }
        return url.toString().trimEnd('/')
    }

    suspend fun serverState(base: String) = withContext(Dispatchers.IO) {
        JSONObject(dataOf(request(Request.Builder().url("$base/api/conclave/state").build())))
    }

    suspend fun createAdmin(base: String, code: String, user: String, password: String): String =
        withContext(Dispatchers.IO) {
            val body = JSONObject().put("code", code).put("username", user).put("password", password)
            val req = jsonRequest(Request.Builder().url("$base/api/conclave/setup-admin"), "POST", body, base).build()
            JSONObject(dataOf(request(req))).getString("username")
        }

    suspend fun login(base: String, user: String, password: String) = withContext(Dispatchers.IO) {
        val body = JSONObject().put("label", "android-${Build.MODEL}")
        val builder = jsonRequest(Request.Builder().url("$base/api/auth/device-tokens"), "POST", body, base)
        val req = withEncryptedAuth(builder, Credentials.basic(user, password, Charsets.UTF_8), base).build()
        try {
            val data = JSONObject(request(req)).getJSONObject("data")
            val tok = data.getString("token")
            val tokId = data.getString("id")
            val exp = data.getLong("expiresAt")
            prefs.edit()
                .putString("url", base)
                .putString("token", tok)
                .putString("tokenId", tokId)
                .putLong("expiresAt", exp)
                .apply()
            upsertSavedAccount(SavedAccount(base, user, tok, tokId, exp))
        } catch (_: Unauthorized) {
            error("Wrong username or password.")
        }
    }

    fun savedAccounts(): List<SavedAccount> {
        val raw = prefs.getString("saved_accounts", null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).map { i ->
                val o = arr.getJSONObject(i)
                SavedAccount(
                    url = o.getString("url"),
                    username = o.getString("username"),
                    token = o.getString("token"),
                    tokenId = o.optString("tokenId", ""),
                    expiresAt = o.optLong("expiresAt", 0L),
                )
            }
        }.getOrDefault(emptyList())
    }

    private fun upsertSavedAccount(account: SavedAccount) {
        val next = savedAccounts().filterNot { it.url == account.url && it.username == account.username } + account
        val arr = JSONArray()
        next.forEach { a ->
            arr.put(JSONObject().put("url", a.url).put("username", a.username)
                .put("token", a.token).put("tokenId", a.tokenId).put("expiresAt", a.expiresAt))
        }
        prefs.edit().putString("saved_accounts", arr.toString()).apply()
    }

    fun switchAccount(account: SavedAccount) {
        avatars.evictAll()
        linkPreviews.evictAll()
        crypto.clearCache()
        prefs.edit()
            .putString("url", account.url)
            .putString("token", account.token)
            .putString("tokenId", account.tokenId)
            .putLong("expiresAt", account.expiresAt)
            .apply()
    }

    fun removeSavedAccount(url: String, username: String) {
        val next = savedAccounts().filterNot { it.url == url && it.username == username }
        val arr = JSONArray()
        next.forEach { a ->
            arr.put(JSONObject().put("url", a.url).put("username", a.username)
                .put("token", a.token).put("tokenId", a.tokenId).put("expiresAt", a.expiresAt))
        }
        prefs.edit().putString("saved_accounts", arr.toString()).apply()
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
        avatars.evictAll()
        linkPreviews.evictAll()
        crypto.clearCache()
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
                stopped = s.optLong("pid") <= 0 || !s.isNull("paneExit"),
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
        dataOf(call(jsonRequest(Request.Builder().url("$baseUrl/$path"), "POST", body)))
    }

    suspend fun put(path: String, body: JSONObject): String = withContext(Dispatchers.IO) {
        dataOf(call(jsonRequest(Request.Builder().url("$baseUrl/$path"), "PUT", body)))
    }

    suspend fun patch(path: String, body: JSONObject): String = withContext(Dispatchers.IO) {
        dataOf(call(jsonRequest(Request.Builder().url("$baseUrl/$path"), "PATCH", body)))
    }

    suspend fun delete(path: String): String = withContext(Dispatchers.IO) {
        dataOf(call(Request.Builder().url("$baseUrl/$path").delete()))
    }

    suspend fun download(path: String, open: () -> OutputStream) = withContext(Dispatchers.IO) {
        val request = authed(Request.Builder().url("$baseUrl/$path")).build()
        http.newCall(request).execute().use { response ->
            if (response.code == 401) throw Unauthorized()
            check(response.isSuccessful) { "HTTP " + response.code }
            response.body.byteStream().use { source -> open().use { target -> source.copyTo(target) } }
        }
    }

    suspend fun downloadWithProgress(
        path: String,
        onProgress: (bytes: Long, total: Long) -> Unit,
        open: () -> OutputStream,
    ) = withContext(Dispatchers.IO) {
        val request = authed(Request.Builder().url("$baseUrl/$path")).build()
        http.newCall(request).execute().use { response ->
            if (response.code == 401) throw Unauthorized()
            check(response.isSuccessful) { "HTTP " + response.code }
            val total = response.body.contentLength()
            val buf = ByteArray(32 * 1024)
            var downloaded = 0L
            response.body.byteStream().use { source ->
                open().use { target ->
                    while (true) {
                        val read = source.read(buf)
                        if (read < 0) break
                        target.write(buf, 0, read)
                        downloaded += read
                        onProgress(downloaded, total)
                    }
                }
            }
        }
    }

    internal suspend fun asset(path: String, limit: Int): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        download(path) {
            object : OutputStream() {
                override fun write(b: Int) {
                    check(buffer.size() < limit) { "This file is too big to show here. Download it instead." }
                    buffer.write(b)
                }
                override fun write(b: ByteArray, offset: Int, length: Int) {
                    check(length <= limit - buffer.size()) { "This file is too big to show here. Download it instead." }
                    buffer.write(b, offset, length)
                }
            }
        }
        return buffer.toByteArray()
    }

    suspend fun upload(path: String, name: String, body: RequestBody): String = withContext(Dispatchers.IO) {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM).addFormDataPart("file", name, body).build()
        dataOf(call(Request.Builder().url("$baseUrl/$path").post(form)))
    }

    suspend fun syncDraft(localKey: String, serverKey: String, text: String) = draftWrites.withLock {
        if (deviceText(localKey) == text) {
            put("api/me/drafts", json("key" to serverKey, "text" to text))
            if (deviceText(localKey) == text) saveDeviceText(localKey, null)
        }
    }

    fun deviceText(key: String): String? = prefs.getString("$baseUrl:$key", null)
    internal fun deviceKeys(prefix: String): List<String> {
        val full = "$baseUrl:$prefix"
        return prefs.all.keys.filter { it.startsWith(full) }.map { it.removePrefix(full) }
    }
    fun saveDeviceText(key: String, value: String?) { prefs.edit().putString("$baseUrl:$key", value).apply() }

    fun deviceLong(key: String) = prefs.getLong("$baseUrl:$key", 0L)
    fun saveDeviceLong(key: String, value: Long) { prefs.edit().putLong("$baseUrl:$key", value).apply() }

    fun deviceInt(key: String) = prefs.getInt(key, 0)
    fun saveDeviceInt(key: String, value: Int) { prefs.edit().putInt(key, value).apply() }
    fun dismissedAnnouncement() = prefs.getString("announcement:$baseUrl", "")
    fun dismissAnnouncement(at: String) { prefs.edit().putString("announcement:$baseUrl", at).apply() }

    /**
     * Live events. `sessions=` names a session that does not exist, so the server sends no terminal
     * output at all (the high-volume part); chat, meeting and task events still arrive.
     */
    fun openEvents(listener: SseListener): EventStream =
        EventStream(http, authed(Request.Builder().url("$baseUrl/api/events?sessions=none&clientId=$clientId")).build(), listener)

    fun openTerminal(id: String, listener: WebSocketListener): WebSocket =
        http.newWebSocket(authed(Request.Builder().url("$baseUrl/ws/sessions/$id/terminal?cid=$clientId")).build(), listener)

    internal fun openCameraStream(path: String, listener: WebSocketListener): WebSocket =
        http.newWebSocket(authed(Request.Builder().url("$baseUrl/$path")).build(), listener)

    internal suspend fun meetingActivity(id: String, open: Boolean): String =
        post("api/meetings/${enc(id)}/activity", json("clientId" to clientId, "open" to open))

    private fun dataOf(body: String): String {
        if (body.trimStart().startsWith("[")) return body
        val envelope = JSONObject(body)
        if (!envelope.optBoolean("success", true)) throw ApiFailure(envelope.str("error") ?: "Request failed", envelope.str("errorCode"))
        if (!envelope.has("success") && !envelope.has("data")) return body
        return envelope.opt("data")?.toString() ?: "null"
    }

    private fun withEncryptedAuth(b: Request.Builder, authValue: String, base: String = baseUrl): Request.Builder {
        val key = runCatching { crypto.serverKey(base) }.getOrNull()
        return if (key != null) {
            b.header("X-Conclave-Auth", crypto.encryptAuthHeader(authValue, key))
        } else {
            b.header("Authorization", authValue)
        }
    }

    private fun jsonRequest(b: Request.Builder, method: String, body: JSONObject, base: String = baseUrl): Request.Builder {
        val key = runCatching { crypto.serverKey(base) }.getOrNull()
        val payload = if (key != null) {
            b.header("X-Conclave-Encrypted", "1")
            crypto.encryptJsonBody(body, key)
        } else {
            body.toString()
        }
        return b.method(method, payload.toRequestBody(JSON))
    }

    private fun authed(b: Request.Builder) = withEncryptedAuth(b, "Bearer ${token.orEmpty()}")

    private fun call(b: Request.Builder): String {
        val usedToken = token.orEmpty()
        val req = withEncryptedAuth(b, "Bearer $usedToken").build()
        try {
            return request(req)
        } catch (err: Unauthorized) {
            if (usedToken == token.orEmpty()) forget()
            throw err
        }
    }

    private fun request(req: Request): String =
        http.newCall(req).execute().use { res ->
            if (res.code == 401) throw Unauthorized()
            val text = res.body.string()
            if (!res.isSuccessful) {
                // The server's own sentence ("Free mode: …", "Not found") beats a bare status code.
                val failure = runCatching { JSONObject(text) }.getOrNull()
                throw ApiFailure(failure?.str("error") ?: "HTTP ${res.code}", failure?.str("errorCode"))
            }
            text
        }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}
