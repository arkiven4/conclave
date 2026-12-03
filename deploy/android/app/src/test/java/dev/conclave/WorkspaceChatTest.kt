package dev.conclave

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    @Test
    fun notificationRulesHonorMentionsKeywordsAndSuppression() {
        val agent = message("root", 1).copy(authorKind = "agent", text = "@SAM can deploy today")
        fun sends(message: Message, here: Boolean = false, dnd: Boolean = false, muted: Boolean = false,
                  level: String = "mentions", keywords: List<String> = emptyList()) =
            notifyMessage(message, "sam", here, dnd, muted, level, keywords)

        assertTrue(sends(agent))
        assertTrue(sends(agent.copy(channel = "dm-alex", text = "Hello")))
        assertTrue(sends(agent.copy(text = "Ready to deploy."), keywords = listOf("DEPLOY")))
        assertFalse(sends(agent.copy(text = "@sam-b deployed"), keywords = listOf("deploy")))
        assertFalse(sends(agent.copy(authorKind = "human")))
        assertFalse(sends(agent, here = true))
        assertFalse(sends(agent, muted = true))
        assertFalse(sends(agent, dnd = true))
        assertFalse(sends(agent, level = "none"))
        assertTrue(sends(agent.copy(text = "Hello"), level = "all"))
        assertFalse(sends(agent.copy(text = "Hello", thread = "parent"), level = "all"))
    }

    @Test
    fun galleryStartsAtTheSelectedReplyAndSkipsDeletedImages() {
        val image = Attachment("a.png", ".conclave-files/a.png", "image/png")
        val doc = Attachment("b.md", ".conclave-files/b.md", "text/plain")
        val root = message("root", 1).copy(files = listOf(image, doc))
        val reply = message("reply", 2).copy(thread = root.id, files = listOf(image))
        val deleted = message("removed", 3).copy(deleted = true, files = listOf(image))
        val rows = listOf(root, reply, deleted)

        val gallery = selectFile(rows, reply, image)
        assertEquals(listOf("root", "reply"), gallery.items.map { it.message.id })
        assertEquals(1, gallery.index)
        assertEquals(listOf(ChatFile(root, doc)), selectFile(rows, root, doc).items)
    }

    @Test
    fun avatarPathsUseTheSameArtworkChoicesAsWeb() {
        val hash = "a".repeat(64)
        assertEquals("api/agents/agent/character/still/$hash.webp", avatarPath("agent", "Name", "character:$hash"))
        assertEquals("api/conclave/avatar?style=lorelei&seed=a%3Ab", avatarPath("agent", "Name", "lorelei:a:b"))
        assertEquals("api/conclave/avatar?style=notionists&seed=Agent%20Name", avatarPath("agent", "Agent Name", "character:bad"))
    }

    @Test
    fun slashCommandsCaptureArgumentsOnlyAtTheStart() {
        assertEquals(listOf("learn", "@demo line one\nline two"), chatCommand.matchEntire("/learn @demo line one\nline two")?.groupValues?.drop(1))
        assertNull(chatCommand.matchEntire("look at /help"))
        assertNull(chatCommand.matchEntire("/"))
    }

    private fun message(id: String, time: Long) = Message(
        id = id, ts = time, channel = "general", thread = null, authorName = "Sam", authorKind = "human",
        text = "original", files = emptyList(), replies = 0, authorId = "sam", deleted = false, pinned = false,
        editedAt = 0L, history = emptyList(), reactions = emptyMap(), taskId = null, priority = null,
        requestAck = false, acks = emptyList(), replyAuthors = emptyList(), repliesLastTs = 0L,
    )
}
