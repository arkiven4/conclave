package dev.conclave

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal val notifyLevels = linkedMapOf("all" to "Every new message", "mentions" to "Mentions, direct messages and keywords", "none" to "Nothing")

internal fun notifyDefaults() = json("desktop" to "mentions", "sound" to true, "keywords" to JSONArray(), "channels" to JSONObject())

internal fun notifyMessage(
    message: Message, user: String, here: Boolean, dnd: Boolean, muted: Boolean, level: String, keywords: List<String>,
): Boolean {
    if (message.deleted || here || dnd || muted || level == "none" || user.isBlank() ||
        (message.authorKind == "human" && message.authorId == user)) return false
    if (message.channel.startsWith("dm-") ||
        Regex("(^|[^\\w@])@${Regex.escape(user)}(?![\\w-])", RegexOption.IGNORE_CASE).containsMatchIn(message.text)) return true
    if (keywords.any { it.isNotBlank() &&
            Regex("(^|\\W)${Regex.escape(it)}(?!\\w)", RegexOption.IGNORE_CASE).containsMatchIn(message.text) }) return true
    return level == "all" && message.thread == null
}

internal const val OPEN_CHAT = "dev.conclave.OPEN_CHAT"
private const val SOUND_CHANNEL = "conclave.chat"
private const val QUIET_CHANNEL = "conclave.chat.quiet"

internal data class ChatDestination(val server: String, val user: String, val workspace: String, val channel: String,
                                    val message: String, val thread: String?)

private fun channels(manager: NotificationManager) {
    manager.createNotificationChannels(listOf(
        NotificationChannel(SOUND_CHANNEL, "Messages", NotificationManager.IMPORTANCE_DEFAULT),
        NotificationChannel(QUIET_CHANNEL, "Messages without sound", NotificationManager.IMPORTANCE_DEFAULT).apply {
            setSound(null, null)
        },
    ))
}

@Composable
internal fun ObserveChatNotifications(api: Api, account: Account, nav: Nav, live: Live, focused: Boolean, mentions: Int) {
    val context = LocalContext.current
    val manager = remember(context) { requireNotNull(context.getSystemService(NotificationManager::class.java)) }
    val hasFocus by rememberUpdatedState(focused)
    val mentionCount by rememberUpdatedState(mentions)
    var preferences by remember { mutableStateOf<JSONObject?>(null) }
    var prefsLoadedAt by remember { mutableLongStateOf(0L) }

    LaunchedEffect(api.notifyRevision, live.generation) {
        prefsLoadedAt = 0
        apiAttempt(nav, {}) { JSONObject(api.get("api/me/prefs")) }?.let {
            preferences = it
            prefsLoadedAt = System.currentTimeMillis()
        }
    }
    LaunchedEffect(manager) { channels(manager) }
    LaunchedEffect(live, account.username) {
        val seen = LinkedHashSet<String>()
        live.events.collect { (event, data) ->
            if (event == "chat:read" && data.optString("user") == account.username) {
                val prefix = data.optString("workspace") + ":" + data.optString("channel") + ":"
                manager.activeNotifications.filter { it.tag?.startsWith(prefix) == true }.forEach {
                    if (it.notification.`when` <= data.optLong("ts")) manager.cancel(it.tag, it.id)
                }
                return@collect
            }
            if (event != "chat:message") return@collect
            val ws = data.optString("workspace")
            val message = data.optJSONObject("message")?.let { runCatching { Parse.message(it) }.getOrNull() } ?: return@collect
            val now = System.currentTimeMillis()
            if (message.editedAt > 0 || message.deleted || message.ts < now - 60_000 || !seen.add(message.id)) return@collect
            if (seen.size > 500) seen.remove(seen.first())
            if (now - prefsLoadedAt > 30_000) apiAttempt(nav, {}) { JSONObject(api.get("api/me/prefs")) }?.let {
                preferences = it
                prefsLoadedAt = System.currentTimeMillis()
            }
            val prefs = preferences ?: return@collect
            val notify = prefs.optJSONObject("notify") ?: notifyDefaults()
            val status = prefs.optJSONObject("status")
            val until = status?.optLong("until") ?: 0L
            val dnd = status?.optString("state") == "dnd" && (until == 0L || until > now)
            val muted = message.channel in prefs.optJSONObject("sidebar")?.optJSONObject(ws)?.optJSONArray("muted").strings()
            val level = notify.optJSONObject("channels")?.str("$ws:${message.channel}") ?: notify.optString("desktop", "mentions")
            val screen = nav.current as? Screen.Space
            val here = hasFocus && screen?.ws?.id == ws && screen.channel == message.channel && message.thread == null
            if (!notifyMessage(message, account.username, here, dnd, muted, level, notify.optJSONArray("keywords").strings())) return@collect
            val sound = notify.optBoolean("sound", true)
            if (hasFocus) {
                if (sound) launch {
                    val tone = runCatching { ToneGenerator(AudioManager.STREAM_NOTIFICATION, 65) }.getOrNull() ?: return@launch
                    try { tone.startTone(ToneGenerator.TONE_PROP_ACK, 270); delay(300) } finally { tone.release() }
                }
                return@collect
            }
            if (!manager.areNotificationsEnabled() || (Build.VERSION.SDK_INT >= 33 &&
                context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)) return@collect
            val destination = Intent(context, MainActivity::class.java).setAction(OPEN_CHAT)
                .setData(Uri.Builder().scheme("conclave").authority("chat").appendPath(ws).appendPath(message.channel).appendPath(message.id).build())
                .putExtra("server", api.baseUrl).putExtra("user", account.username).putExtra("thread", message.thread)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            val pending = PendingIntent.getActivity(context, 0, destination, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val place = if (message.channel.startsWith("dm-")) "Direct message" else "#" + message.channel
            val text = message.text.take(200).ifBlank { "Sent a file" }
            val notification = Notification.Builder(context, if (sound) SOUND_CHANNEL else QUIET_CHANNEL)
                .setSmallIcon(R.drawable.ic_chat_notification).setContentTitle("${message.authorName} · $place").setContentText(text)
                .setStyle(Notification.BigTextStyle().bigText(text)).setWhen(message.ts).setNumber(mentionCount)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setContentIntent(pending).build()
            manager.notify("$ws:${message.channel}:${message.id}", 1, notification)
        }
    }
}

@Composable
internal fun NotificationSettings(api: Api, nav: Nav, focused: Boolean) {
    val context = LocalContext.current
    val manager = remember(context) { requireNotNull(context.getSystemService(NotificationManager::class.java)) }
    var allowed by remember { mutableStateOf(manager.areNotificationsEnabled()) }
    var value by remember { mutableStateOf<JSONObject?>(null) }
    var keyword by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var saved by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed = manager.areNotificationsEnabled() }
    LaunchedEffect(focused) { allowed = manager.areNotificationsEnabled() }
    LaunchedEffect(Unit) {
        value = apiAttempt(nav, { error = it }) {
            JSONObject(api.get("api/me/prefs")).optJSONObject("notify") ?: notifyDefaults()
        }
    }
    fun save(onSaved: () -> Unit = {}, change: (JSONObject) -> Unit) {
        if (busy) return
        val next = JSONObject(value?.toString() ?: return)
        change(next)
        busy = true
        error = null
        saved = false
        scope.launch {
            val result = apiAttempt(nav, { error = it }) { JSONObject(api.put("api/me/notify", next)) }
            if (result != null) {
                value = result
                api.notifyRevision++
                saved = true
                onSaved()
            }
            busy = false
        }
    }
    error?.let { ErrorBanner("$it Try saving again.") }
    if (busy) Meta("Saving…")
    if (saved) Meta("Saved. Your notification preferences apply on every device.", Web.ok)
    val current = value
    if (current == null) {
        if (error == null) Text("Loading…", color = Web.muted)
        return
    }
    Text("These follow you on every device. Do not disturb (your status menu) silences everything.", color = Web.muted)
    WorkBox {
        Text("Notifications on this device", style = MaterialTheme.typography.titleLarge)
        Text(if (allowed) "Allowed on this device." else "Blocked on this device.")
        Row(Modifier.fillMaxWidth()) {
            if (!allowed && Build.VERSION.SDK_INT >= 33) QuietButton({ permission.launch(Manifest.permission.POST_NOTIFICATIONS) }) {
                Text("Allow notifications")
            }
            QuietButton({
                context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
            }) { Text("Device notification settings") }
        }
    }
    WorkBox {
        Text("Notify me about", style = MaterialTheme.typography.titleLarge)
        notifyLevels.forEach { (key, label) ->
            Row(Modifier.clickable(enabled = !busy) { save { it.put("desktop", key) } }, verticalAlignment = Alignment.CenterVertically) {
                RadioButton(current.optString("desktop", "mentions") == key, { save { it.put("desktop", key) } }, enabled = !busy)
                Text(label)
            }
        }
        CheckLabel("Play a sound", current.optBoolean("sound", true), enabled = !busy) { new -> save { it.put("sound", new) } }
    }
    WorkBox {
        Text("Keywords", style = MaterialTheme.typography.titleLarge)
        Text("A message with one of these words notifies you like a mention (any case, whole word). Add 2–40 characters per keyword, up to 20 keywords.", color = Web.muted)
        val words = current.optJSONArray("keywords").strings()
        val word = keyword.trim()
        Row(verticalAlignment = Alignment.CenterVertically) {
            WebField(keyword, { if (it.length <= 40) keyword = it }, modifier = Modifier.weight(1f), enabled = !busy, label = "New keyword",
                placeholder = { Text("deploy") }, singleLine = true)
            QuietButton({
                save(onSaved = { keyword = "" }) { it.put("keywords", JSONArray(words + word)) }
            }, enabled = !busy && word.length >= 2 && words.size < 20 && words.none { it.equals(word, true) }) { Text("Add") }
        }
        words.forEach { existing ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(existing)
                QuietButton({ save { it.put("keywords", JSONArray(words - existing)) } }, enabled = !busy) { Text("Remove $existing") }
            }
        }
    }
    val overrides = current.optJSONObject("channels")
    if (overrides != null && overrides.length() > 0) {
        Text("Channels with their own setting", style = MaterialTheme.typography.titleLarge)
        overrides.keys().forEach { key ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(key.replaceFirst(":", " · ") + ": " + notifyLevels[overrides.optString(key)].orEmpty())
                QuietButton({ save { it.optJSONObject("channels")?.remove(key) } }, enabled = !busy) { Text("Use default") }
            }
        }
    }
}
