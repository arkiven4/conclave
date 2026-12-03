package dev.conclave

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    @Test
    fun freeProvidersTableAndTeamChoicesCoverCloudTiersAndLeadRule() {
        assertEquals("groq", freeProviderForHost("https://api.groq.com/openai/v1")?.id)
        assertFalse(freeProviderForHost("https://api.groq.com/openai/v1")!!.mayTrain)
        assertEquals("gemini", freeProviderForHost("https://generativelanguage.googleapis.com/v1beta/openai")?.id)
        assertTrue(freeProviderForHost("https://generativelanguage.googleapis.com/v1beta/openai")!!.mayTrain)
        assertEquals("nvidia", freeProviderForHost("https://integrate.api.nvidia.com/v1")?.id)
        assertNull(freeProviderForHost("http://127.0.0.1:8080"))

        assertEquals(listOf("qwen:free"), freeEndpointModels("https://openrouter.ai/api", listOf("qwen:free", "paid-model")))
        assertEquals(listOf("llama-3.3-70b-versatile"), freeEndpointModels("https://api.groq.com/openai/v1", listOf("llama-3.3-70b-versatile")))
        assertEquals(listOf("gemini-2.5-flash"), freeEndpointModels("https://generativelanguage.googleapis.com/v1beta/openai", listOf("gemini-2.5-flash")))
        assertEquals(listOf("meta/llama-3.1-8b-instruct"), freeEndpointModels("https://integrate.api.nvidia.com/v1", listOf("meta/llama-3.1-8b-instruct")))

        assertTrue(isFreeCloudBaseUrl("opencode", "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile"))
        assertTrue(isFreeCloudBaseUrl("opencode", null, "opencode/minimax-m2.5-free"))
        assertFalse(isFreeCloudBaseUrl("claude", null, ""))
        assertFalse(isFreeCloudBaseUrl("opencode", "http://127.0.0.1:8080", "local-model"))

        val promoted = changeTeamRow(listOf(TeamRow(0, "Mira", "reviewer", "free")), TeamRow(0, "Mira", "lead", "free"))
        assertEquals("subscription", promoted.first().tier)
    }
}
