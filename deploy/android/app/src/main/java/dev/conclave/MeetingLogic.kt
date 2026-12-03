package dev.conclave

import java.text.BreakIterator
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor

internal fun galleryFit(n: Int, w: Double, h: Double, gap: Double, ratio: Double): Int {
    var best = 0.0
    for (cols in 1..n) {
        val rows = ceil(n.toDouble() / cols)
        val tile = minOf((w - gap * (cols - 1)) / cols, (h - gap * (rows - 1)) / rows * ratio)
        best = maxOf(best, tile)
    }
    return floor(best).toInt()
}

internal enum class TileMood(val label: String, val thought: String = "") {
    Needs("Needs approval", "✋"), Stuck("Timed out", "⚠️"), Speaking("Speaking", "💬"),
    Working("Working", "💻"), Waiting("Waiting for a turn", "⌛"), Done("Finished", "🎉"),
    Idle("Idle", "💭"), Offline("Offline"), Rest("Not started"),
}

internal data class TileStatus(val mood: TileMood, val label: String = mood.label)

internal fun tileStatus(
    state: String, round: Int, last: Turn?, queued: Boolean, waiting: Boolean,
    session: SessionInfo?, approval: Boolean, speaking: Boolean, active: Boolean,
): TileStatus {
    val live = state == "running" || state == "closing"
    val opening = live && waiting
    val working = session?.isWorking == true
    val recent = last != null && last.round >= round - 1
    val mood = when {
        state == "ended" -> TileMood.Done
        approval -> TileMood.Needs
        speaking -> TileMood.Speaking
        recent && last?.skipped == "timeout" && !opening && !working -> TileMood.Stuck
        active -> TileMood.Working
        session == null || (recent && last?.skipped == "unreachable" && !opening && !working) -> TileMood.Offline
        opening -> TileMood.Speaking
        working -> TileMood.Working
        live && queued -> TileMood.Waiting
        last?.round == round -> TileMood.Done
        !session?.id.isNullOrEmpty() -> TileMood.Idle
        else -> TileMood.Rest
    }
    return TileStatus(mood, if (mood == TileMood.Done && last?.pass == true) "Passed" else mood.label)
}

internal fun Turn.displayText() = when {
    skipped != null -> "Skipped ($skipped)"
    pass -> "Passed"
    else -> text
}

internal const val BREATH_MS = 360L
internal const val SETTLE_MS = 400L
internal const val REPLAY_SOURCE = "Transcript only. Tool activity, file counts, and individual wait times were not recorded."

internal fun lineDuration(text: String) = (text.length * 55L).coerceIn(1100L, 6200L)

internal fun Turn.speechLines(): List<String> {
    if (by == "human" || pass || skipped != null) return emptyList()
    val iterator = BreakIterator.getSentenceInstance(Locale.ENGLISH)
    return text.lineSequence().flatMap { line ->
        iterator.setText(line)
        buildList {
            var start = iterator.first()
            while (true) {
                val end = iterator.next()
                if (end == BreakIterator.DONE) break
                val text = line.substring(start, end).trim()
                if (text.isNotEmpty()) add(text)
                start = end
            }
        }
    }.toList()
}

internal data class ReplayEntry(val turn: Turn, val seek: Long)
internal data class MeetingCue(val by: String, val text: String, val at: Long, val end: Long, val phase: Phase) {
    enum class Phase { Breath, Line, Caption }
}
internal data class MeetingReplay(
    val duration: Long, val participants: List<String>, val entries: List<ReplayEntry>,
    val lanes: Map<String, List<ReplayEntry>>, val cues: List<MeetingCue>,
) {
    fun cueAt(time: Long): MeetingCue? = cues.lastAt(time, MeetingCue::at)?.takeIf { time < it.end }
    fun lastTurn(by: String, time: Long): Turn? = lanes[by]?.lastAt(time, ReplayEntry::seek)?.turn

    fun facts(meeting: Meeting, name: (String) -> String): List<String> {
        val replies = lanes.mapValues { (_, turns) -> turns.count { !it.turn.pass && it.turn.skipped == null && it.turn.text.isNotBlank() } }
        val most = replies.values.maxOrNull() ?: 0
        val busiest = replies.filterValues { it == most }.keys.joinToString(transform = name)
        val failure = entries.firstOrNull { it.turn.by != "human" && it.turn.skipped != null }?.turn
        var previous = meeting.startedAt
        var longest = 0L
        var afterGap: Turn? = null
        val runs = mutableMapOf<String, Pair<String, Int>>()
        val repeats = mutableMapOf<String, Int>()
        entries.forEach { (turn) ->
            if (turn.by != "human") {
                val before = previous
                if (before != null && turn.ts - before > longest) {
                    longest = turn.ts - before
                    afterGap = turn
                }
                if (before == null || turn.ts >= before) previous = turn.ts
                val text = turn.text.trim()
                if (text.isEmpty() || turn.pass || turn.skipped != null) runs.remove(turn.by)
                else {
                    val run = runs[turn.by]
                    val count = if (run?.first == text) run.second + 1 else 1
                    runs[turn.by] = text to count
                    if (count > (repeats[turn.by] ?: 1)) repeats[turn.by] = count
                }
            }
        }
        return listOf(
            "Agents: " + participants.joinToString(transform = name).ifEmpty { "None" },
            "Most replies: " + if (most == 0) "None" else "$busiest ($most)",
            "First recorded failure: " + (failure?.let { "${name(it.by)} · ${it.displayText()}" } ?: "None in the transcript"),
            "Longest gap before an agent turn: " + (afterGap?.let { "${replayTime(longest)} · ${name(it.by)}" } ?: "No recorded gap"),
            "Possible loops: " + repeats.entries.joinToString { (id, n) -> "${name(id)} ($n identical replies in a row)" }
                .ifEmpty { "No repeated replies" },
        )
    }
}

private fun <T> List<T>.lastAt(time: Long, position: (T) -> Long): T? {
    val result = binarySearch { position(it).compareTo(time) }
    return getOrNull(if (result >= 0) result else -result - 2)
}

internal fun buildReplay(meeting: Meeting): MeetingReplay {
    val ordered = meeting.turns.sortedBy(Turn::ts)
    val origin = minOf(meeting.startedAt ?: meeting.createdAt, ordered.firstOrNull()?.ts ?: Long.MAX_VALUE)
    val participants = (meeting.participants + ordered.map(Turn::by)).distinct().filter { it != "human" }
    val cues = mutableListOf<MeetingCue>()
    var cursor = 0L
    val entries = ordered.map { turn ->
        cursor = maxOf(cursor, turn.ts - origin)
        val lines = turn.speechLines()
        val entry = ReplayEntry(turn, cursor + if (lines.isEmpty()) 0 else BREATH_MS)
        fun cue(text: String, phase: MeetingCue.Phase, duration: Long) {
            cues.add(MeetingCue(turn.by, text, cursor, cursor + duration, phase))
            cursor += duration
        }
        if (lines.isEmpty()) cue(turn.displayText(), MeetingCue.Phase.Caption,
            if (turn.by == "human") lineDuration(turn.text) else 1400L)
        else {
            cue(lines.first(), MeetingCue.Phase.Breath, BREATH_MS)
            lines.forEach { cue(it, MeetingCue.Phase.Line, lineDuration(it)) }
            cursor += SETTLE_MS
        }
        entry
    }
    val lanes = entries.groupBy { it.turn.by }
    return MeetingReplay(maxOf(cursor, meeting.updatedAt - origin), participants, entries, participants.associateWith { lanes[it].orEmpty() }, cues)
}

internal fun replayTime(ms: Long): String {
    val seconds = ms.coerceAtLeast(0) / 1000
    return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}

internal fun meetingDemo(workspace: String) = Meeting(
    "demo", workspace, "general", "Demo · Library signs", "review", listOf("tansy", "ivo"), null,
    "ended", 2, 2, emptyList(), listOf(
        Turn("human", 1, "Check the new library signs before printing.", false, null, 500),
        Turn("tansy", 1, "The arrows are clear. Could we make the type larger?", false, null, 3500),
        Turn("ivo", 1, "", false, "unreachable", 10000),
        Turn("ivo", 2, "The sample uses larger type now.", false, null, 14000),
        Turn("tansy", 2, "I can read it from the entrance.", false, null, 18000),
    ), "The team reviewed a sample sign from the entrance.", listOf("Print the sample with larger type."), null,
    startedAt = 0, updatedAt = 25000,
)

internal val demoAgents = listOf(Agent("tansy", "Tansy", "Reviewer", ""), Agent("ivo", "Ivo", "Builder", "")).associateBy(Agent::id)
