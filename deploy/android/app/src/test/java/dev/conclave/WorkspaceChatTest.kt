package dev.conclave

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WorkspaceChatTest {
    @Test
    fun markdownKeepsCodeAndHtmlAsText() {
        val blocks = chatBlocks("# Title\n> <b>literal</b>\n1. First\n" +
            "\u0060\u0060\u0060Kotlin\nval n = 1\n  println(n)\n\u0060\u0060\u0060")
        assertEquals(listOf("heading", "quote", "list", "code"), blocks.map { it.kind })
        assertEquals("<b>literal</b>", blocks[1].text)
        assertEquals(ChatBlock("code", "val n = 1\n  println(n)", "kotlin"), blocks.last())
        assertNull(webUrl("javascript:alert(1)"))
        assertNull(webUrl("https://user:pass@example.com/"))
        assertEquals("https://example.com/", webUrl("https://example.com/"))
    }

    @Test
    fun draggingMovesAcrossGroupsAndPreservesTheOtherRows() {
        val initial = SidebarPrefs(favs = listOf("general", "design"), sort = "recent",
            categories = listOf(SidebarCategory("cat-one", "Project", listOf("build", "tests"))))
        val updated = initial.moving("design", "cat-one", "tests")
        assertEquals(listOf("general"), updated.favs)
        assertEquals(listOf("build", "design", "tests"), updated.categories.single().items)
        assertEquals("manual", updated.sort)
    }

    @Test
    fun eventUpdatesPreserveThreadSummaryAndDoNotDuplicateTheRow() {
        val root = message("root", 1).copy(replies = 2, repliesLastTs = 5L, replyAuthors = listOf("sam"))
        val before = listOf(root, message("next", 2))
        val edit = message("root", 1).copy(text = "updated", editedAt = 10L, reactions = mapOf("👍" to listOf("sam")))
        val after = mergeMessages(before, listOf(edit), retainNewer = false)
        assertEquals(listOf("root", "next"), after.map { it.id })
        assertEquals("updated", after.first().text)
        assertEquals(2, after.first().replies)
        assertEquals(listOf("sam"), after.first().reactions.getValue("👍"))
        assertEquals(5L, mergeMessages(after, listOf(root), retainNewer = true).first().repliesLastTs)
    }

    @Test
    fun caseSlugMatchesWorkspaceFolderNamingRules() {
        assertEquals("Cafe-team", caseSlug("  Café team!  "))
        assertEquals("workspace", caseSlug("!"))
        assertEquals(60, caseSlug("x".repeat(61)).length)
    }

    private fun message(id: String, time: Long) = Message(
        id = id, ts = time, channel = "general", thread = null, authorName = "Sam", authorKind = "human",
        text = "original", files = emptyList(), replies = 0, authorId = "sam", deleted = false, pinned = false,
        editedAt = 0L, history = emptyList(), reactions = emptyMap(), taskId = null, priority = null,
        requestAck = false, acks = emptyList(), replyAuthors = emptyList(), repliesLastTs = 0L,
    )
}
