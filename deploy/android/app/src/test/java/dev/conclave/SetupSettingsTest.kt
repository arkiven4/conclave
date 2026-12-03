package dev.conclave

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SetupSettingsTest {
    @Test
    fun memberSetupSkipsHubSteps() {
        assertEquals(listOf("This computer", "Coding agents", "Your profile"), setupSteps(member = true))
        assertEquals(listOf("This computer", "Coding agents", "Models", "Computers", "First agents", "Your profile"),
            setupSteps(member = false))
    }

    @Test
    fun changingLeadUpdatesBothRows() {
        val mira = TeamRow(0, "Mira", "lead")
        val arun = TeamRow(1, "Arun", "backend")
        val lena = TeamRow(2, "Lena", "frontend")
        val newLead = arun.copy(role = "lead")
        assertEquals(listOf(mira.copy(role = "reviewer"), newLead, lena),
            changeTeamRow(listOf(mira, arun, lena), newLead))
    }

    @Test
    fun presenceTimersUseRelativeHoursAndLocalCalendar() {
        val zone = ZoneId.of("Asia/Jakarta")
        val now = Instant.parse("2026-12-03T15:00:00Z").toEpochMilli()
        assertEquals(now + 1_800_000L, presenceEnd("0.5", now, zone))
        assertEquals(Instant.parse("2026-12-03T16:59:59Z").toEpochMilli(), presenceEnd("today", now, zone))
        assertEquals(Instant.parse("2026-12-04T02:00:00Z").toEpochMilli(), presenceEnd("tomorrow", now, zone))
        assertNull(presenceEnd("", now, zone))
    }

    @Test
    fun linkPreviewSkipsCodeAndUsesFirstWebLink() {
        val message = "```txt\nhttps://example.org/in-fence\n```\n`https://example.org/in-code` [first](https://example.org/first) https://example.org/later"
        assertEquals("https://example.org/first", firstPreviewLink(message))
        assertNull(firstPreviewLink("`https://example.org/in-code`"))
    }
}
