@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package dev.conclave

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject
import java.time.ZoneId
import java.util.Locale
import java.util.UUID

private val profileLanguages = listOf(
    "en" to "English", "id" to "Bahasa Indonesia", "zh-CN" to "中文 (简体)", "ja" to "日本語",
    "es" to "Español", "de" to "Deutsch", "fr" to "Français",
)

internal fun profileAvatar(profile: JSONObject?): String =
    profile?.optJSONObject("avatar")?.let { "${it.optString("style")}:${it.optString("seed")}" }.orEmpty()

private fun faces(seed: String) =
    listOf(seed) + List(5) { seed.take(58) + "-" + UUID.randomUUID().toString().take(5) }

@Composable
internal fun FacePick(api: Api, style: String, seed: String, label: String, selected: Boolean,
                      showLabel: Boolean = false, pick: () -> Unit) {
    Column(
        Modifier.size(if (showLabel) 111.dp else 76.dp, if (showLabel) 100.dp else 76.dp)
            .background(Web.surface, Web.panel)
            .border(2.dp, if (selected) Web.accent else Web.border, Web.panel)
            .semantics { contentDescription = label }.selectable(selected, role = Role.RadioButton, onClick = pick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        val faceShape = androidx.compose.foundation.shape.RoundedCornerShape(3.dp)
        Box(Modifier.background(Color(0xFFF1F5F9), faceShape)) {
            ChatAvatar(api, "", seed, "agent", "$style:$seed", 56.dp, faceShape)
        }
        if (showLabel) Text(label, Modifier.padding(top = 6.dp), style = webText(13))
    }
}

@Composable
internal fun ProfileForm(api: Api, nav: Nav, account: Account, saveLabel: String = "Save profile",
                         onSaved: suspend (JSONObject) -> Unit) {
    val profile = workData(nav, api, account.username) {
        val saved = JSONObject(api.get("api/conclave/profile")).optJSONObject("profile")
        val about = if (account.admin) JSONObject(api.get("api/agents/user-profile")).rows("entries")
            .joinToString("\n\n") { it.optString("text") } else ""
        saved to about
    }
    WorkResult(profile) { (saved, oldAbout) ->
        var name by remember { mutableStateOf(saved?.optString("displayName") ?: account.username) }
        var style by remember { mutableStateOf(saved?.optJSONObject("avatar")?.optString("style") ?: avatarStyles.first()) }
        var seed by remember { mutableStateOf(saved?.optJSONObject("avatar")?.optString("seed") ?: account.username) }
        var seeds by remember { mutableStateOf(faces(seed)) }
        val locale = Locale.getDefault()
        var language by remember {
            mutableStateOf(saved?.optString("language") ?: locale.toLanguageTag()
                .takeIf { tag -> profileLanguages.any { it.first == tag } } ?: locale.language.ifBlank { "en" })
        }
        val zones = remember { ZoneId.getAvailableZoneIds().sorted() }
        var zone by remember {
            mutableStateOf(saved?.optString("timezone") ?: ZoneId.systemDefault().id.takeIf { it in zones } ?: "UTC")
        }
        var about by remember { mutableStateOf(oldAbout) }
        var savedAbout by remember { mutableStateOf(oldAbout) }

        WorkBox {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.border(3.dp, Web.accent, CircleShape).padding(3.dp)
                    .background(Color(0xFFF1F5F9), CircleShape)) {
                    ChatAvatar(api, account.username, name, "agent", "$style:$seed", 96.dp)
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    WorkField("Display name", name) { name = it.take(60) }
                    Meta("How agents and other people see you.")
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Choice("Language", language, (profileLanguages + (language to language)).distinctBy { it.first },
                        modifier = Modifier.fillMaxWidth()) { language = it }
                    Meta("Agents answer you in this language.")
                }
                TimeZoneChoice(zone, zones, Modifier.weight(1f)) { zone = it }
            }
        }
        WorkBox {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Avatar style")
                Actions {
                    avatarStyles.forEach { option ->
                        val label = option.split('-').joinToString(" ") { it.replaceFirstChar(Char::uppercaseChar) }
                        FacePick(api, option, seed, label, option == style, showLabel = true) { style = option }
                    }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Pick a face")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp),
                    itemVerticalAlignment = Alignment.CenterVertically) {
                    seeds.forEachIndexed { index, face ->
                        FacePick(api, style, face, "Face ${index + 1}", face == seed) { seed = face }
                    }
                    WorkButton("More faces") { seeds = faces(seed) }
                }
            }
        }
        if (account.admin) {
            WorkField("About you, and how agents should work with you", about, lines = 5,
                hint = "e.g. Backend developer. Explain trade-offs briefly. Never push without asking.") { about = it.take(1300) }
            Meta("Every agent reads this (it is the shared USER.md memory). One fact per paragraph. Do not put passwords or keys here.")
        }
        WithWorkActions(nav) { state, run ->
            WorkButton(if (state.busy) "Saving…" else saveLabel, primary = true, enabled = name.isNotBlank() && !state.busy) {
                run {
                    val result = JSONObject(api.put("api/conclave/profile", json(
                        "displayName" to name.trim(), "avatar" to json("style" to style, "seed" to seed),
                        "language" to language, "timezone" to zone,
                    ))).getJSONObject("profile")
                    if (account.admin && about != savedAbout) {
                        val entries = about.split(Regex("\\n\\s*\\n")).map(String::trim).filter(String::isNotEmpty)
                        api.put("api/agents/user-profile", json("entries" to JSONArray(entries)))
                        savedAbout = about
                    }
                    onSaved(result)
                    state.status = "Profile saved. Agents will use these preferences."
                }
            }
        }
    }
}

@Composable
private fun TimeZoneChoice(zone: String, zones: List<String>, modifier: Modifier, pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    SelectBox("Time zone", zone, { open = true }, modifier)
    if (open) {
        val scroll = rememberLazyListState(initialFirstVisibleItemIndex = zones.indexOf(zone).coerceAtLeast(0))
        AlertDialog(
            onDismissRequest = { open = false }, title = { Text("Time zone") },
            text = {
                LazyColumn(Modifier.heightIn(max = 360.dp), state = scroll) {
                    items(zones, key = { it }) { value ->
                        WebMenuItem({ Text(value, color = if (value == zone) Web.accent else Web.text) }, {
                            pick(value)
                            open = false
                        })
                    }
                }
            },
            confirmButton = { QuietButton({ open = false }) { Text("Cancel") } },
        )
    }
}
