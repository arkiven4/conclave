@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package dev.conclave

import android.animation.ValueAnimator
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Slider
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

private typealias Recipe = Map<String, String>
private data class Preset(val value: String, val label: String, val style: String?, val colors: List<Color>)
private data class Part(val key: String, val label: String, val options: List<Preset>)
private data class PartGroup(val label: String, val parts: List<Part>)
private val deskSlots = listOf("d1", "d2", "d3")
private val sliderParts = setOf("hair", "eyes", "outfit", "room")

private fun readPresets(raw: String): List<PartGroup> = JSONArray(raw).objects { group ->
    PartGroup(group.getString("group"), group.getJSONArray("fields").objects { field ->
        Part(field.getString("key"), field.getString("label"), field.getJSONArray("options").objects { option ->
            val colors = option.optJSONArray("colors")
            Preset(option.getString("value"), option.getString("label"), option.str("style"),
                List(colors?.length() ?: 0) { Color(android.graphics.Color.parseColor(colors!!.getString(it))) })
        })
    })
}

private fun randomRecipe(parts: List<Part>, base: String? = null, random: () -> Double = Math::random): Recipe {
    fun pick(options: List<Preset>) = options[(random() * options.size).toInt()].value
    val options = parts.associate { it.key to it.options }
    val recipe = parts.associate { it.key to pick(it.options) }.toMutableMap()
    if (base != null) recipe["base"] = base
    val feminine = recipe.getValue("base") == "cewek"
    recipe["hair"] = pick(options.getValue("hair").filter { it.style != if (feminine) "m" else "f" })
    for ((key, chance) in listOf("ears" to .5, "head" to .55, "face" to .6, "back" to .8)) {
        if (random() < chance) recipe[key] = options.getValue(key).first().value
    }
    val facialHair = setOf("kumis", "janggut")
    if (feminine && recipe["face"] in facialHair)
        recipe["face"] = pick(options.getValue("face").filter { it.value !in facialHair })
    recipe["d1"] = pick(options.getValue("d1").filter { it.value != recipe["d3"] })
    recipe["d2"] = pick(options.getValue("d2").filter { it.value != recipe["d1"] && it.value != recipe["d3"] })
    return recipe
}

private fun recipeForAgent(id: String, parts: List<Part>): Recipe {
    // The same unsigned 32-bit seed and overflow as the web editor.
    var seed = 2166136261L.toInt()
    for (char in id) seed = (seed xor char.code) * 16777619
    return randomRecipe(parts, random = {
        seed = (seed xor (seed ushr 15)) * 2246822507L.toInt()
        seed = seed xor (seed ushr 13)
        (seed.toLong() and 0xffffffffL) / 4294967296.0
    })
}

@Composable
internal fun CharacterMaker(
    api: Api, nav: Nav, id: String, name: String, avatar: String, foreground: Boolean, changed: () -> Unit,
) {
    val context = LocalContext.current
    val groups = remember(context) {
        readPresets(context.assets.open("character-presets.json").bufferedReader().use { it.readText() })
    }
    val parts = remember(groups) { groups.flatMap { it.parts } }
    val initial = remember(id, parts) { recipeForAgent(id, parts) }
    val path = "api/agents/${enc(id)}/character"
    var manifest by remember(api, id) { mutableStateOf<JSONObject?>(null) }
    var draft by remember(api, id) { mutableStateOf<Recipe?>(null) }
    val history = remember(api, id) { mutableStateListOf<Recipe>() }
    var revision by remember(api, id) { mutableLongStateOf(1) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun savedRecipe(): Recipe? = manifest?.optJSONObject("recipe")?.let { saved ->
        parts.associate { it.key to saved.getString(it.key) }
    }
    fun load(raw: String) {
        manifest = raw.takeUnless { it == "null" }?.let { JSONObject(it) }
        val next = savedRecipe() ?: initial
        if (draft != next) revision++
        draft = next
        history.clear()
    }
    LaunchedEffect(api, id) {
        apiAttempt(nav, { error = it }) { load(api.get(path)) }
    }

    val recipe = draft
    if (recipe == null) {
        error?.let { ErrorBanner(it) } ?: Meta("Loading character…")
        return
    }

    fun edit(next: Recipe) {
        if (next == recipe) return
        history.add(recipe)
        draft = next
        revision++
        status = ""
        error = null
    }
    fun act(progress: String, success: String, action: suspend () -> Unit) {
        if (busy) return
        busy = true
        status = progress
        error = null
        scope.launch {
            try {
                if (apiAttempt(nav, { error = it }) { action(); true } == true) {
                    status = success
                    changed()
                } else status = ""
            } finally {
                busy = false
            }
        }
    }

    val still = manifest?.optJSONObject("assets")?.str("still")?.let { "character:$it" }
    val quality = remember(api, api.appearanceRevision) { api.deviceText("characterQuality") ?: "high" }
    val stillOnly = remember(foreground, quality) { quality == "avatar" || !ValueAnimator.areAnimatorsEnabled() }
    val wire = remember(recipe) { JSONObject(recipe).toString() }
    val preview = characterPreview(api, id, foreground, wire, revision, if (stillOnly) 1 else if (quality == "low") 5 else 12, stillOnly)
    val unsaved = recipe != savedRecipe()
    val previewPanel: @Composable () -> Unit = {
        WorkBox {
            Strong("Preview")
            BoxWithConstraints(Modifier.widthIn(max = 400.dp).fillMaxWidth().aspectRatio(1f)
                .clip(Web.row).background(Web.surface2).semantics { contentDescription = "$name's character" }) {
                val size = maxWidth
                val frame = preview.image.value
                if (frame != null) Image(frame.bitmap.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                else if (still != null && !unsaved) ChatAvatar(api, id, name, "agent", still, size, Web.row)
            }
            val ready = preview.ready.value
            val previewError = preview.error.value
            if (status.isNotEmpty()) Meta(status)
            else if (unsaved && !ready && previewError == null && foreground) Meta("Making preview…")
            (error ?: previewError)?.let { ErrorBanner(it) }
            Actions {
                WorkButton("Random", enabled = !busy) { edit(randomRecipe(parts, recipe.getValue("base"))) }
                WorkButton("Undo", enabled = !busy && history.isNotEmpty()) {
                    draft = history.removeAt(history.lastIndex)
                    revision++
                    status = ""
                    error = null
                }
                WorkButton("Save", primary = true, enabled = !busy && unsaved && ready) {
                    act("Saving…", "Saved.") { load(api.post("$path/bake", json("recipe" to JSONObject(recipe)))) }
                }
                if (still != null && avatar != still) WorkButton("Use as avatar", enabled = !busy) {
                    act("", "Avatar updated.") { api.patch("api/agents/${enc(id)}", json("avatar" to still)) }
                }
                if (manifest != null) WorkButton("Remove", enabled = !busy) { confirmRemove = true }
            }
        }
    }
    val fields: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            groups.forEach { group ->
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Strong(group.label)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        group.parts.forEach { part ->
                            val options = part.options.filter { option ->
                                part.key !in deskSlots || deskSlots.none { it != part.key && recipe[it] == option.value }
                            }
                            MakerPart(part, options, recipe.getValue(part.key), !busy) { edit(recipe + (part.key to it)) }
                        }
                    }
                }
            }
        }
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val wide = maxWidth >= 650.dp
        if (wide) Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
            Column(Modifier.weight(2f)) { fields() }
            Column(Modifier.weight(1f)) { previewPanel() }
        } else Column(verticalArrangement = Arrangement.spacedBy(16.dp)) { previewPanel(); fields() }
    }
    if (confirmRemove) ConfirmWork("Remove this character?", "Remove", { confirmRemove = false }) {
        act("", "Removed.") { api.delete(path); load("null") }
    }
}

@Composable
private fun MakerPart(part: Part, options: List<Preset>, value: String, enabled: Boolean, set: (String) -> Unit) {
    val selected = options.indexOfFirst { it.value == value }.coerceAtLeast(0)
    var slider by remember(value) { mutableStateOf<Float?>(null) }
    val shown = options[slider?.roundToInt() ?: selected]
    val swatches = options.first().colors.isNotEmpty()
    Column(Modifier.width(if (swatches) 192.dp else 144.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Choice(part.label, shown.value, options.map { it.value to it.label }, enabled, modifier = Modifier.fillMaxWidth()) {
            slider = null
            set(it)
        }
        if (part.key in sliderParts) {
            Slider(value = slider ?: selected.toFloat(), onValueChange = { slider = it },
                modifier = Modifier.fillMaxWidth().semantics {
                    contentDescription = part.label
                    stateDescription = shown.label
                },
                enabled = enabled, valueRange = 0f..options.lastIndex.toFloat(), steps = options.size - 2,
                onValueChangeFinished = {
                    slider?.let { set(options[it.roundToInt()].value) }
                    slider = null
                })
        }
        if (swatches) FlowRow {
            options.forEach { option ->
                val selectedSwatch = option.value == value
                Box(Modifier.size(44.dp).semantics { contentDescription = option.label }
                    .selectable(selectedSwatch, enabled = enabled, role = Role.RadioButton) { set(option.value) },
                    contentAlignment = Alignment.Center) {
                    Row(Modifier.size(30.dp).clip(Web.row)
                        .border(if (selectedSwatch) 2.dp else 1.dp, if (selectedSwatch) Web.accent else Web.borderStrong, Web.row)
                        .padding(3.dp).clip(Web.control)) {
                        option.colors.forEach { color -> Box(Modifier.weight(1f).fillMaxHeight().background(color)) }
                    }
                }
            }
        }
    }
}
