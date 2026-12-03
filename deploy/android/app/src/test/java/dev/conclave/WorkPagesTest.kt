package dev.conclave

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WorkPagesTest {
    @Test
    fun taskBoardPlacesCancelledTasksWithCompletedWork() {
        assertEquals("Queued", taskColumn("queued"))
        assertEquals("Running", taskColumn("running"))
        assertEquals("Needs you", taskColumn("failed"))
        assertEquals("Needs you", taskColumn("review"))
        assertEquals("Done", taskColumn("done"))
        assertEquals("Done", taskColumn("cancelled"))
        assertNull(taskColumn("unknown"))
    }

    @Test
    fun defaultOfficeMatchesWebUnsignedHash() {
        assertEquals("office-06", defaultOffice("mira"))
        assertEquals("office-06", defaultOffice("agent-computer"))
    }

    @Test
    fun stoppedTerminalTakesPriorityOverWorkingStatus() {
        val session = SessionInfo("id", "Work", "agent", "busy", true, "/workspace")
        assertEquals("working", session.state)
        assertEquals("stopped", session.copy(stopped = true).state)
        assertEquals("idle", session.copy(status = "idle", isWorking = false).state)
    }
}
