package dev.agentmeet

import org.junit.Assert.assertEquals
import org.junit.Test

class SseParserTest {
    @Test
    fun parsesNamedMultiLineEventsAndSkipsComments() {
        val got = mutableListOf<Pair<String, String>>()
        val p = SseParser { n, d -> got += n to d }
        listOf(
            ": padding", "event: chat:message", "data: {\"a\":1,", "data: \"b\":2}", "",
            "", // a second blank line emits nothing
            "event: agent:meeting\r", "data:{}\r", "\r",
            "data: plain", "",
        ).forEach(p::line)
        assertEquals(
            listOf("chat:message" to "{\"a\":1,\n\"b\":2}", "agent:meeting" to "{}", "message" to "plain"),
            got,
        )
    }
}
