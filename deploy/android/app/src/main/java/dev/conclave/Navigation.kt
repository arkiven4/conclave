package dev.conclave

import androidx.compose.runtime.mutableStateListOf

internal data class Account(val username: String, val admin: Boolean, val displayName: String?, val avatar: String = "")

internal data class Boot(val needsAdmin: Boolean, val setupDone: Boolean, val account: Account?)

internal enum class Gate { Loading, Admin, SignIn, Setup, Profile, Ready }

internal fun routeGate(boot: Boot?): Gate = when {
    boot == null -> Gate.Loading
    boot.needsAdmin -> Gate.Admin
    boot.account == null -> Gate.SignIn
    boot.account.admin && !boot.setupDone -> Gate.Setup
    boot.account.displayName == null -> Gate.Profile
    else -> Gate.Ready
}

sealed interface Screen {
    data object Home : Screen
    data object Support : Screen
    data object Setup : Screen
    data object NewWorkspace : Screen
    data class Global(val destination: Destination) : Screen
    data class Space(val ws: Workspace, val channel: String = "general", val message: String? = null, val thread: String? = null) : Screen
    data class WorkspaceSettings(val ws: Workspace, val channel: String = "general") : Screen
    data class MeetingRoom(val ws: Workspace, val id: String) : Screen
    data class NewMeeting(val ws: Workspace, val channel: String) : Screen
    data class AgentDetail(val id: String) : Screen
    data class Terminal(val session: SessionInfo) : Screen
}

class Nav(private val onSignedOut: () -> Unit) {
    private val stack = mutableStateListOf<Screen>(Screen.Home)
    val current: Screen get() = stack.last()
    internal var workspaceAction: ((String) -> Unit)? = null
    internal var workspaceKeys: ((android.view.KeyEvent) -> Boolean)? = null
    val canGoBack: Boolean get() = stack.size > 1

    fun push(screen: Screen) {
        if (screen != current) stack.add(screen)
    }

    fun pop() {
        if (canGoBack) stack.removeAt(stack.lastIndex)
    }

    fun replace(screen: Screen) { stack[stack.lastIndex] = screen }

    fun allWorkspaces() { stack.subList(1, stack.size).clear() }

    fun signedOut() {
        stack.subList(1, stack.size).clear()
        onSignedOut()
    }
}
