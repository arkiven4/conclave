package dev.conclave

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NavigationTest {
    @Test
    fun gatePrecedenceMatchesWeb() {
        val adminWithoutProfile = Account("admin", admin = true, displayName = null)
        val admin = adminWithoutProfile.copy(displayName = "Admin")
        val member = Account("member", admin = false, displayName = "Member")

        assertEquals(Gate.Loading, routeGate(null))
        assertEquals(Gate.Admin, routeGate(Boot(needsAdmin = true, setupDone = false, account = null)))
        assertEquals(Gate.Admin, routeGate(Boot(needsAdmin = true, setupDone = true, account = admin)))
        assertEquals(Gate.SignIn, routeGate(Boot(needsAdmin = false, setupDone = false, account = null)))
        assertEquals(Gate.Setup, routeGate(Boot(needsAdmin = false, setupDone = false, account = adminWithoutProfile)))
        assertEquals(Gate.Profile, routeGate(Boot(needsAdmin = false, setupDone = true, account = adminWithoutProfile)))
        assertEquals(Gate.Profile, routeGate(Boot(needsAdmin = false, setupDone = false, account = member.copy(displayName = null))))
        assertEquals(Gate.Ready, routeGate(Boot(needsAdmin = false, setupDone = false, account = member)))
        assertEquals(Gate.Ready, routeGate(Boot(needsAdmin = false, setupDone = true, account = admin)))
    }

    @Test
    fun backReturnsToChannelAfterMeetingAndSkipsReplacedForm() {
        val nav = Nav {}
        val ws = Workspace("w", "Workspace", null, emptyList(), false)
        val general = Screen.Space(ws)
        val channel = Screen.Space(ws, "design")
        val form = Screen.NewMeeting(ws, "design")
        val meeting = Screen.MeetingRoom(ws, "meeting")
        nav.push(general)
        nav.push(channel)
        nav.push(channel)
        nav.push(form)
        nav.replace(meeting)
        assertEquals(meeting, nav.current)
        nav.pop()
        assertEquals(channel, nav.current)
        nav.pop()
        assertEquals(general, nav.current)
        assertTrue(nav.canGoBack)
        nav.pop()
        nav.pop()
        assertEquals(Screen.Home, nav.current)
        assertFalse(nav.canGoBack)
    }

    @Test
    fun signOutClearsAuthenticatedHistory() {
        var signedOut = false
        val nav = Nav { signedOut = true }
        nav.push(Screen.Global(Destination.Sessions))
        nav.signedOut()

        assertTrue(signedOut)
        assertFalse(nav.canGoBack)
        assertEquals(Screen.Home, nav.current)
    }
}
