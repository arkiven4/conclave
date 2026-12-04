package dev.conclave

import android.animation.ValueAnimator
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

private val settingsTabs = listOf(
    "Your profile", "Coding agents", "Models", "Computers", "Meetings", "Safety", "Remote access",
    "Backups", "Appearance", "Announcement", "Notifications", "App updates", "Classic view", "Setup",
)

@Composable
internal fun SettingsScreen(api: Api, nav: Nav, account: Account, focused: Boolean, profileChanged: (JSONObject) -> Unit) {
    var selected by remember { mutableStateOf(settingsTabs.first()) }
    val uri = LocalUriHandler.current
    val body: @Composable () -> Unit = {
        key(selected) {
            WorkColumn(Modifier.widthIn(max = 900.dp).fillMaxSize().imePadding()) {
                val lead = when (selected) {
                    "Classic view" -> "Opens in your browser. Use terminal tabs, split panes, files, git, respawn and system settings."
                    "Setup" -> "Run the first-run setup again. Nothing is deleted; every step can be skipped."
                    else -> ""
                }
                WorkPageHeading(selected, lead) {
                    when {
                        selected == "Classic view" -> WorkButton("Open the classic view", primary = true) {
                            openWebUrl(uri, "${api.baseUrl}/index.html")
                        }
                        selected == "Setup" && account.admin -> WorkButton("Open setup", primary = true) { nav.push(Screen.Setup) }
                    }
                }
                when (selected) {
                    "Your profile" -> ProfileForm(api, nav, account, onSaved = { profileChanged(it) })
                    "Coding agents" -> CodingAgentsForm(api, nav, account.admin)
                    "Models" -> ModelsForm(api, nav)
                    "Computers" -> MemberComputerForm(api, nav)
                    "Meetings" -> MeetingSettings(api)
                    "Safety" -> SafetySettings(api, nav, account.admin)
                    "Remote access" -> RemoteAccessSettings(api, nav)
                    "Backups" -> BackupSettings(api, nav, account.admin)
                    "Appearance" -> AppearanceSettings(api, focused)
                    "Announcement" -> AnnouncementSettings(api, nav, account.admin)
                    "Notifications" -> NotificationSettings(api, nav, focused)
                    "App updates" -> AppUpdatesSettings(api)
                    "Setup" -> if (!account.admin) Meta("Only an admin can open setup.")
                }
            }
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        if (maxWidth >= 700.dp) Row(Modifier.fillMaxSize()) {
            Column(Modifier.width(280.dp).fillMaxHeight().background(Web.side).verticalScroll(rememberScrollState())
                .padding(vertical = 16.dp)) {
                Text("Settings", Modifier.padding(start = 16.dp, bottom = 13.dp), color = Color.White,
                    style = MaterialTheme.typography.titleLarge)
                settingsTabs.forEach { label ->
                    val active = label == selected
                    Box(Modifier.fillMaxWidth().heightIn(min = 38.dp)
                        .background(if (active) Color.White.copy(alpha = .08f) else Color.Transparent)
                        .selectable(active, role = Role.Tab) { selected = label }) {
                        if (active) Box(Modifier.matchParentSize(), contentAlignment = Alignment.CenterStart) {
                            Spacer(Modifier.width(4.dp).fillMaxHeight().background(Web.brand))
                        }
                        Text(label, Modifier.align(Alignment.CenterStart).padding(start = 20.dp),
                            color = if (active) Color.White else Web.sideText)
                    }
                    Spacer(Modifier.height(8.dp))
                }
            }
            Box(Modifier.weight(1f)) { body() }
        } else Column(Modifier.fillMaxSize()) {
            Box(Modifier.padding(horizontal = 16.dp)) {
                Choice("Settings", selected, settingsTabs.map { it to it }) { selected = it }
            }
            Box(Modifier.weight(1f)) { body() }
        }
    }
}

private data class MeetingLimit(val key: String, val label: String, val default: Int, val range: IntRange, val unit: String)

private val meetingLimits = listOf(
    MeetingLimit("maxRounds", "Rounds", 3, 1..10, "at most"),
    MeetingLimit("maxChars", "Turn length", 2000, 200..8000, "characters"),
    MeetingLimit("turnTimeoutSec", "Skip a turn after", 300, 30..1800, "seconds"),
    MeetingLimit("maxMinutes", "End the meeting after", 60, 1..240, "minutes"),
)

internal fun Api.meetingDefaults(): JSONObject {
    val stored = deviceText("meetingDefaults")?.let { runCatching { JSONObject(it) }.getOrNull() }
    val result = json("leadModerates" to (stored?.optBoolean("leadModerates", true) ?: true))
    meetingLimits.forEach { field ->
        val value = stored?.optInt(field.key, field.default)?.takeIf { it in field.range } ?: field.default
        result.put(field.key, value)
    }
    return result
}

@Composable
private fun MeetingSettings(api: Api) {
    val stored = remember { api.meetingDefaults() }
    val values = remember { mutableStateMapOf(*meetingLimits.map { it.key to stored.optString(it.key) }.toTypedArray()) }
    var lead by remember { mutableStateOf(stored.optBoolean("leadModerates")) }
    var saved by remember { mutableStateOf(false) }
    Meta("What a new meeting starts with. You can still change each meeting when you start it.")
    WorkGrid(meetingLimits) { field, modifier ->
        WorkBox(modifier) {
            Text(field.label)
            WebField(values[field.key].orEmpty(), { values[field.key] = it.filter(Char::isDigit).take(4); saved = false },
                Modifier.fillMaxWidth().semantics { contentDescription = field.label }, singleLine = true,
                isError = values[field.key]?.toIntOrNull()?.let { it !in field.range } ?: true,
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number))
            Meta(field.unit)
        }
    }
    CheckLabel("The workspace lead moderates when it takes part", lead) { lead = it; saved = false }
    val valid = meetingLimits.all { field -> values[field.key]?.toIntOrNull()?.let { it in field.range } == true }
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        WorkButton("Save", primary = true, enabled = valid) {
            val body = json("leadModerates" to lead)
            meetingLimits.forEach { body.put(it.key, values.getValue(it.key).toInt()) }
            api.saveDeviceText("meetingDefaults", body.toString())
            saved = true
        }
        if (saved) Meta("Saved on this device. The next meeting starts with these defaults.")
    }
}

@Composable
private fun SafetySettings(api: Api, nav: Nav, admin: Boolean) {
    val agents = if (admin) workData(nav, api) { api.get("api/agents").rows() } else null
    val settings = workData(nav, api) { JSONObject(api.get("api/settings")) }
    val estop = if (admin) workData(nav, api, api.estopRevision) { JSONObject(api.get("api/agents/estop")) } else null
    listOfNotNull(agents?.error, settings.error, estop?.error).forEach { ErrorBanner(it) }
    var confirm by remember { mutableStateOf(false) }
    val list = agents?.value.orEmpty()
    val held = list.isNotEmpty() && list.all { it.optJSONObject("permissions")?.optBoolean("autoApproveSkills", true) == false }
    val stopped = estop?.value?.optBoolean("active") == true
    var busyLabel by remember { mutableStateOf("Saving…") }
    WithWorkActions(nav) { state, run ->
        fun stop(on: Boolean) {
            busyLabel = if (on) "Stopping…" else "Resuming…"
            run {
                api.post("api/agents/estop", json("on" to on))
                api.estopRevision++
                state.status = if (on) "Agents stopped. Turn off Emergency stop to allow work again."
                    else "Emergency stop is off. Agents can work again."
            }
        }
        if (state.busy) Meta(busyLabel)
        val context = androidx.compose.ui.platform.LocalContext.current
        val prefs = remember { context.getSharedPreferences("conclave", android.content.Context.MODE_PRIVATE) }
        var appLock by remember { mutableStateOf(isAppLockEnabled(prefs)) }
        val deviceLockReady = remember { canUseDeviceLock(context) }
        WorkBox(Modifier.fillMaxWidth()) {
            CheckLabel("Require biometric or device PIN on launch", appLock, enabled = deviceLockReady) { enabled ->
                appLock = enabled
                setAppLockEnabled(prefs, enabled)
            }
            Meta(if (deviceLockReady) "Locks Conclave with your phone's fingerprint, face, or PIN." else "Set a screen lock in Android Settings to enable.")
        }
        WorkGrid(listOf("skills", "delegation", "voice", "stop")) { control, modifier ->
            WorkBox(modifier) {
                when (control) {
                    "skills" -> {
                        CheckLabel("New skills stay off until I approve them", held, enabled = admin && !state.busy && list.isNotEmpty()) { hold ->
                            busyLabel = "Saving…"
                            run {
                                val failed = mutableListOf<String>()
                                for (agent in list) {
                                    val permissions = agent.optJSONObject("permissions") ?: JSONObject()
                                    val updated = JSONObject(permissions.toString()).put("autoApproveSkills", !hold)
                                    try {
                                        api.patch("api/agents/${enc(agent.id())}", json("permissions" to updated))
                                    } catch (_: ApiFailure) {
                                        failed.add(agent.optString("name"))
                                    }
                                }
                                if (failed.isEmpty()) state.status = if (hold) "Saved. New skills will wait under Skills → Waiting for OK."
                                    else "Saved. New skills can be used immediately."
                                else state.error = "Not saved for ${failed.joinToString(", ")}. Try saving again."
                                agents?.reload()
                            }
                        }
                        Meta("Every agent: a skill it writes waits under Skills → Waiting for OK. Set per agent on its page.")
                    }
                    "delegation" -> {
                        CheckLabel("Agents may delegate only inside their org chart", true, enabled = false) {}
                        Meta("Always on: the server refuses a hand-off to anyone the chart does not allow.")
                    }
                    "voice" -> {
                        CheckLabel("Voice dictation through Claude", settings.value?.optBoolean("claudeVoiceEnabled") == true,
                            enabled = admin && settings.value != null && !state.busy) {
                            busyLabel = "Saving…"
                            run {
                                api.put("api/settings", json("claudeVoiceEnabled" to it))
                                state.status = if (it) "Saved. Voice dictation is on." else "Saved. Voice dictation is off."
                                settings.reload()
                            }
                        }
                        Meta("Off for security unless you need it. Self-update runs only when you press Update in the classic view.")
                    }
                    else -> {
                        CheckLabel("Emergency stop", stopped, enabled = admin && estop?.value != null && !state.busy) {
                            if (it) confirm = true else stop(false)
                        }
                        Meta("Stops every agent until you turn it off.")
                    }
                }
            }
        }
        if (confirm) ConfirmWork("Stop every agent now? Meetings pause and no new work starts until you turn it off.",
            "Emergency stop", { confirm = false }) { stop(true) }
    }
}

@Composable
private fun RemoteAccessSettings(api: Api, nav: Nav) {
    val uri = LocalUriHandler.current
    val status = workData(nav, api) { JSONObject(api.get("api/tunnel/status")) }
    WorkResult(status) { value ->
        WorkBox {
            val url = value.str("url")
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Tunnel", Modifier.width(120.dp), color = Web.muted)
                if (value.optBoolean("running")) {
                    Text(if (url == null) "running" else "running ·")
                    if (url != null) QuietButton({ openWebUrl(uri, url) }, modifier = Modifier.weight(1f, fill = false)) { Text(url) }
                } else Text("off")
            }
            Facts("Login" to if (value.optBoolean("loginConfigured")) "password set" else "no password: anyone with the link gets in")
            Meta("Turn the tunnel on or off in the classic Conclave settings (System → Remote access).")
            WorkButton("Open the classic view", primary = true) { openWebUrl(uri, "${api.baseUrl}/index.html") }
        }
    }
}

@Composable
private fun BackupSettings(api: Api, nav: Nav, admin: Boolean) {
    val backups = workData(nav, api) { JSONObject(api.get("api/config-backups")) }
    WorkResult(backups) { data ->
        val settings = data.optJSONObject("settings")
        Meta("Settings are copied to ${data.optString("dir")} when they change. Keeps ${settings?.optInt("keepCount")} copies, ${settings?.optInt("keepDays")} days.")
        var restore by remember { mutableStateOf<JSONObject?>(null) }
        var pending by remember { mutableStateOf("") }
        WithWorkActions(nav, showFeedback = false) { state, run ->
            WorkButton("Back up now", primary = true, enabled = admin && !state.busy) {
                pending = "Backing up…"
                run {
                    api.post("api/config-backups")
                    backups.reload()
                    state.status = "Backed up. The new copy appears below."
                }
            }
            if (state.busy) Meta(pending)
            WorkFeedback(state)
            val rows = data.rows("backups").take(20)
            if (rows.isEmpty()) Meta("No backups yet. Use Back up now to save a copy of your settings.")
            WorkGrid(rows) { backup, modifier ->
                WorkBox(modifier) {
                    val date = dateTime(backup.optLong("createdAt"))
                    Strong(date)
                    Meta(backup.optString("reason") + " · " + backup.rows("files").joinToString(", ") { it.optString("name") })
                    Box(Modifier.semantics { contentDescription = "Restore $date" }) {
                        WorkButton("Restore", enabled = admin && !state.busy) { restore = backup }
                    }
                }
            }
            restore?.let { backup ->
                val date = dateTime(backup.optLong("createdAt"))
                ConfirmWork("Restore the settings from $date? A copy of the current ones is taken first.", "Restore",
                    { restore = null }) {
                    pending = "Restoring…"
                    run {
                        api.post("api/config-backups/${enc(backup.id())}/restore")
                        backups.reload()
                        state.status = "Restored the backup from $date. The previous settings were backed up first."
                    }
                }
            }
        }
    }
}

private val zoomOptions = listOf("0.9" to "Small", "1" to "Normal", "1.15" to "Large")
private val qualityOptions = listOf(
    "ultra" to "Ultra (60 fps)", "high" to "High (30 fps)", "medium" to "Medium (15 fps)",
    "low" to "Low (5 fps)", "avatar" to "Avatar only",
)

private fun Api.setAppearance(key: String, value: String) {
    saveDeviceText(key, value)
    appearanceRevision++
}

@Composable
private fun AppearanceSettings(api: Api, focused: Boolean) {
    var zoom by remember { mutableStateOf(api.deviceText("textZoom") ?: "1") }
    var collapse by remember { mutableStateOf(api.deviceInt("collapseImages") == 1) }
    var previews by remember { mutableStateOf(api.deviceText("linkPreviews") != "0") }
    var quality by remember { mutableStateOf(api.deviceText("characterQuality") ?: "high") }
    var sound by remember { mutableStateOf(api.deviceText("meetingMuted") == "0") }
    var voice by remember { mutableStateOf(api.deviceText("meetingVoice") ?: "babble") }
    var volume by remember { mutableFloatStateOf(api.deviceText("meetingVolume")?.toFloatOrNull()?.coerceIn(0f, 1f) ?: .6f) }
    var face by remember { mutableStateOf(api.deviceText("avatarStyle") ?: avatarStyles.first()) }
    val reduced = remember(focused) { !ValueAnimator.areAnimatorsEnabled() }
    var saved by remember { mutableStateOf(false) }
    Meta(if (saved) "Saved on this device." else "Kept on this device.")
    val cards: List<@Composable (Modifier) -> Unit> = listOf(
        { modifier -> WorkBox(modifier) {
                Strong("Text size")
                SettingsRadios(zoomOptions, zoom) { zoom = it; saved = true; api.setAppearance("textZoom", it) }
        } },
        { modifier -> WorkBox(modifier) {
                Strong("Messages")
                CheckLabel("Show link previews", previews) {
                    previews = it
                    saved = true; api.setAppearance("linkPreviews", if (it) "1" else "0")
                }
                CheckLabel("Collapse image previews by default", collapse) {
                    collapse = it
                    saved = true
                    api.saveDeviceInt("collapseImages", if (it) 1 else 0)
                }
        } },
        { modifier -> WorkBox(modifier) {
                Strong("Character quality")
                SettingsRadios(qualityOptions, if (reduced) "avatar" else quality, enabled = !reduced) {
                    quality = it
                    saved = true; api.setAppearance("characterQuality", it)
                }
                if (reduced) Meta("Reduced motion is on.")
        } },
        { modifier -> WorkBox(modifier) {
                Strong("Meeting sound")
                CheckLabel("Play meeting sound", sound) { sound = it; saved = true; api.setAppearance("meetingMuted", if (it) "0" else "1") }
                Choice("Voice", voice, listOf("babble" to "Babble", "browser" to "Browser (local)")) {
                    voice = it
                    saved = true; api.setAppearance("meetingVoice", it)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Volume")
                    Slider(volume, { volume = it }, Modifier.widthIn(max = 320.dp).semantics { contentDescription = "Volume" },
                        onValueChangeFinished = { saved = true; api.setAppearance("meetingVolume", volume.toString()) }, steps = 19)
                }
        } },
    )
    WorkGrid(cards) { card, modifier -> card(modifier) }
    Section("Face style for new agents")
    Actions {
        avatarStyles.forEach { style ->
            FacePick(api, style, "Conclave", style, face == style) { face = style; saved = true; api.setAppearance("avatarStyle", style) }
        }
    }
}

@Composable
private fun SettingsRadios(options: List<Pair<String, String>>, selected: String, enabled: Boolean = true,
                           select: (String) -> Unit) {
    Actions {
        options.forEach { (id, label) ->
            Row(Modifier.heightIn(min = 44.dp).selectable(id == selected, enabled = enabled, role = Role.RadioButton) { select(id) },
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                RadioButton(id == selected, onClick = null, enabled = enabled)
                Text(label, color = if (enabled) Web.text else Web.muted)
            }
        }
    }
}

@Composable
private fun AnnouncementSettings(api: Api, nav: Nav, admin: Boolean) {
    if (!admin) {
        Meta("Only an admin can set the announcement.")
        return
    }
    val announcement = workData(nav, api) {
        api.get("api/announcement").takeUnless { it == "null" }?.let(::JSONObject) ?: JSONObject()
    }
    WorkResult(announcement) { current ->
        var draft by remember(current) { mutableStateOf(current.optString("text")) }
        WorkBox {
            Strong("Announcement banner")
            Meta("One line under the header for everyone, for example planned downtime. Empty removes it.")
            WithWorkActions(nav) { state, run ->
                WorkField("Announcement banner", draft, enabled = !state.busy) { draft = it.take(300) }
                fun save(text: String) = run {
                    api.put("api/announcement", json("text" to text))
                    state.status = if (text.isBlank()) "Removed." else "Shown to everyone. Reload a page to see it."
                    api.announcementRevision++
                    announcement.reload()
                }
                Actions {
                    WorkButton(if (state.busy) "Saving…" else "Save", primary = true, enabled = !state.busy) { save(draft) }
                    if (current.str("text") != null) WorkButton("Remove", enabled = !state.busy) { save("") }
                }
            }
        }
    }
}

@Composable
private fun AppUpdatesSettings(api: Api) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val current = remember { OtaUpdater.currentVersion(context) }
    val st = OtaUpdater.state

    WorkBox {
        Strong("Installed version")
        Meta("${current.versionName} (build ${current.versionCode})")
        when (st) {
            is OtaState.Idle -> Meta("Tap Check for updates to see if a newer APK is hosted on this server.")
            is OtaState.Checking -> Meta("Checking for updates…")
            is OtaState.UpToDate -> Meta("You are on the latest version.")
            is OtaState.Available -> {
                Strong("Update available: ${st.release.versionName} (build ${st.release.versionCode})")
                if (st.release.releaseNotes.isNotBlank()) Meta(st.release.releaseNotes)
                val mb = "%.1f MB".format(st.release.sizeBytes / (1024.0 * 1024.0))
                Meta("Size: $mb")
            }
            is OtaState.NeedsPermission -> {
                Meta("Allow Conclave to install unknown apps in Android Settings, then tap Download & install again.")
            }
            is OtaState.Downloading -> {
                val pct = if (st.total > 0) " (${(st.bytes * 100 / st.total).coerceIn(0, 100)}%)" else ""
                Meta("Downloading ${st.release.versionName}$pct…")
            }
            is OtaState.Installing -> Meta("Opening system installer…")
            is OtaState.Installed -> Meta("Update installed.")
            is OtaState.Failed -> ErrorBanner(st.message)
        }
        Actions {
            val busy = st is OtaState.Checking || st is OtaState.Downloading || st is OtaState.Installing
            WorkButton(if (st is OtaState.Checking) "Checking…" else "Check for updates", enabled = !busy) {
                scope.launch { OtaUpdater.check(api, context, silent = false) }
            }
            val actionable = when (st) {
                is OtaState.Available -> st.release
                is OtaState.NeedsPermission -> st.release
                is OtaState.Failed -> st.release
                else -> null
            }
            if (actionable != null) {
                WorkButton("Download & install", primary = true, enabled = !busy) {
                    scope.launch { OtaUpdater.downloadAndInstall(api, context, actionable) }
                }
            }
        }
    }
}
