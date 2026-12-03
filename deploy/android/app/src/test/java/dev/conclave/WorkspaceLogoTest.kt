package dev.conclave

import org.junit.Assert.assertEquals
import org.junit.Test

class WorkspaceLogoTest {
    @Test
    fun parsesWorkspaceLogoFields() {
        val hash = "a".repeat(64)
        assertEquals(WorkspaceLogo.Initials, parseWorkspaceLogo(null, null, null, null))
        assertEquals(WorkspaceLogo.Initials, parseWorkspaceLogo("initials", null, null, null))
        assertEquals(WorkspaceLogo.Icon("flask", "amber"), parseWorkspaceLogo("icon", "flask", "amber", null))
        assertEquals(WorkspaceLogo.Image(hash), parseWorkspaceLogo("image", null, null, hash))
        assertEquals(WorkspaceLogo.Initials, parseWorkspaceLogo("image", null, null, "../logo"))
        assertEquals(WorkspaceLogo.Initials, parseWorkspaceLogo("icon", "unknown", "amber", null))
        assertEquals(WorkspaceLogo.Initials, parseWorkspaceLogo("icon", "flask", "unknown", null))
    }
}
