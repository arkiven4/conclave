package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

private val presenceLabels = linkedMapOf(
    "online" to "Online", "away" to "Away", "dnd" to "Do not disturb", "offline" to "Offline",
)
private val dndOptions = listOf(
    "0.5" to "30 minutes", "1" to "1 hour", "2" to "2 hours", "tomorrow" to "Tomorrow 9:00", "" to "Until I turn it off",
)
private val clearOptions = listOf(
    "" to "Don't clear", "0.5" to "30 minutes", "1" to "1 hour", "4" to "4 hours", "today" to "Today",
)

internal fun presenceEnd(option: String, now: Long, zone: ZoneId): Long? {
    val day = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return when (option) {
        "today" -> day.atTime(23, 59, 59).atZone(zone).toInstant().toEpochMilli()
        "tomorrow" -> day.plusDays(1).atTime(LocalTime.of(9, 0)).atZone(zone).toInstant().toEpochMilli()
        else -> option.toDoubleOrNull()?.let { now + (it * 3_600_000).toLong() }
    }
}

private fun presenceColor(state: String) = when (state) {
    "away" -> Color(0xFFF5AB00)
    "dnd" -> Web.error
    "offline" -> Color(0xFF94A3B8)
    else -> Color(0xFF3DB887)
}

@Composable
internal fun AccountMenu(api: Api, nav: Nav, account: Account, connected: Boolean, connectionLabel: String,
                         status: JSONObject?, onStatus: (JSONObject) -> Unit, onError: (String) -> Unit, onLogout: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    var dnd by remember { mutableStateOf(false) }
    var custom by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val until = status?.optLong("until") ?: 0L
    val clearAt = status?.optLong("clearAt") ?: 0L
    var now by remember(status) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(until, clearAt) {
        listOf(until, clearAt).filter { it > 0 }.distinct().sorted().forEach { timestamp ->
            delay((timestamp - System.currentTimeMillis()).coerceAtLeast(0L))
            now = System.currentTimeMillis()
        }
    }
    val currentState = if (until in 1..now) "online" else status?.optString("state", "online") ?: "online"
    val currentText = status?.str("text")?.takeUnless { clearAt in 1..now }
    val currentEmoji = status?.str("emoji")?.takeUnless { clearAt in 1..now }
    val name = account.displayName?.ifBlank { account.username } ?: account.username
    val presence = presenceLabels[currentState] ?: presenceLabels.getValue("online")

    fun set(next: JSONObject) {
        busy = true
        scope.launch {
            try {
                apiAttempt(nav, onError) { JSONObject(api.put("api/me/status", next)) }?.let { saved ->
                    onStatus(saved)
                    api.notifyRevision++
                }
            } finally {
                busy = false
            }
        }
    }

    fun expiry(option: String) = presenceEnd(option, System.currentTimeMillis(), ZoneId.systemDefault())

    fun setPresence(state: String, duration: String = "") {
        val next = json("state" to state)
        expiry(duration)?.let { next.put("until", it) }
        if (currentText != null) {
            next.put("text", currentText)
            currentEmoji?.let { next.put("emoji", it) }
            if (clearAt > now) next.put("clearAt", clearAt)
        }
        set(next)
        open = false
        dnd = false
    }

    Box {
        Box(
            Modifier.size(Web.rowHeight).semantics {
                contentDescription = "$name, ${if (connected) presence else connectionLabel}"
            }.clickable(role = Role.Button, enabled = !busy) {
                now = System.currentTimeMillis()
                open = true
                scope.launch {
                    apiAttempt(nav, {}) { JSONObject(api.get("api/me/prefs")).optJSONObject("status") }
                        ?.takeIf { open && !busy }?.let(onStatus)
                }
            }, contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.size(28.dp).background(Color(0xFFF1F5F9), CircleShape), contentAlignment = Alignment.Center) {
                if (account.avatar.isNotEmpty()) ChatAvatar(api, account.username, name, "agent", account.avatar, 28.dp)
                else Box(Modifier.fillMaxSize().background(Color.White.copy(alpha = .16f), CircleShape),
                    contentAlignment = Alignment.Center) {
                    Text(account.username.take(1).uppercase(), color = Color.White, style = MaterialTheme.typography.labelLarge)
                }
                Box(Modifier.align(Alignment.BottomEnd).size(10.dp)
                    .background(if (connected) presenceColor(currentState) else Web.brand, CircleShape).border(2.dp, Web.chrome, CircleShape))
            }
        }
        WebMenu(open, { open = false; dnd = false }) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                Strong(name)
                Meta(listOfNotNull(account.username, "admin".takeIf { account.admin }, connectionLabel).joinToString(" · "))
            }
            HorizontalDivider()
            if (dnd) {
                dndOptions.forEach { (value, label) ->
                    WebMenuItem({ Text(label) }, { setPresence("dnd", value) })
                }
                WebMenuItem({ Text("‹ Back") }, { dnd = false })
            } else {
                WebMenuItem({ Text(if (currentText == null) "💬 Set a custom status"
                    else listOfNotNull(currentEmoji, currentText).joinToString(" ")) }, {
                    open = false
                    custom = true
                })
                presenceLabels.forEach { (state, label) ->
                    WebMenuItem(
                        text = { Text(label) }, onClick = { if (state == "dnd") dnd = true else setPresence(state) },
                        leadingIcon = { Box(Modifier.size(10.dp).background(presenceColor(state), CircleShape)) },
                        trailingIcon = {
                            if (state == "dnd") {
                                val expires = until.takeIf { currentState == state && it > now }
                                Text(if (expires == null) "›" else
                                    "until " + DateTimeFormatter.ofPattern("EEE HH:mm").withZone(ZoneId.systemDefault())
                                        .format(Instant.ofEpochMilli(expires)) + " ›", color = Web.muted)
                            } else if (state == currentState) Text("✓", color = Web.accent)
                        },
                    )
                }
                val saved = api.savedAccounts().filterNot { it.url == api.baseUrl && it.username == account.username }
                if (saved.isNotEmpty()) {
                    HorizontalDivider()
                    saved.forEach { acc ->
                        WebMenuItem(
                            text = { Text("Switch to ${acc.username} (${acc.url.removePrefix("https://").removePrefix("http://")})") },
                            onClick = {
                                open = false
                                api.switchAccount(acc)
                                nav.signedOut()
                            },
                        )
                    }
                }
                WebMenuItem({ Text("Sign out") }, { open = false; onLogout() })
            }
        }
    }
    if (custom) {
        var emoji by remember { mutableStateOf(currentEmoji ?: "💬") }
        var text by remember { mutableStateOf(currentText.orEmpty()) }
        var after by remember { mutableStateOf("") }
        fun save(value: String) {
            val next = json("state" to currentState)
            if (until > now) next.put("until", until)
            if (value.isNotBlank()) {
                next.put("emoji", emoji.trim().ifBlank { "💬" })
                next.put("text", value.trim())
                expiry(after)?.let { next.put("clearAt", it) }
            }
            set(next)
            custom = false
        }
        AlertDialog(
            onDismissRequest = { custom = false }, title = { Text("Set a custom status") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        WebField(emoji, { emoji = it.take(16) }, Modifier.width(78.dp),
                            label = "Emoji", singleLine = true)
                        WebField(text, { text = it.take(100) }, Modifier.weight(1f),
                            placeholder = { Text("What's your status?") }, singleLine = true,
                            label = "Status")
                    }
                    Choice("Clear after", after, clearOptions) { after = it }
                    if (currentText != null) WorkButton("Clear status") { save("") }
                }
            },
            confirmButton = { WorkButton("Set", primary = true) { save(text) } },
            dismissButton = { WorkButton("Cancel") { custom = false } },
        )
    }
}
