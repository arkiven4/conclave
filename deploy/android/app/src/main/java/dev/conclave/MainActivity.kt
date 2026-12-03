package dev.conclave

import android.content.Context
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException

class MainActivity : ComponentActivity() {
    private var shellKeys: ((KeyEvent) -> Boolean)? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val api = Api(getSharedPreferences("conclave", Context.MODE_PRIVATE))
        setContent {
            ConclaveTheme {
                Surface(Modifier.fillMaxSize()) {
                    Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing)) {
                        App(api) { shellKeys = it }
                    }
                }
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        if (event.action == KeyEvent.ACTION_DOWN && shellKeys?.invoke(event) == true) true
        else super.dispatchKeyEvent(event)
}

@Composable
private fun App(api: Api, installKeys: (((KeyEvent) -> Boolean)?) -> Unit) {
    var boot by remember { mutableStateOf<Boot?>(null) }
    var url by remember { mutableStateOf(api.baseUrl) }
    var error by remember { mutableStateOf<String?>(null) }
    val nav = remember {
        Nav {
            api.forget()
            boot = Boot(false, boot?.setupDone == true, null)
        }
    }

    LaunchedEffect(Unit) {
        boot = if (url.isEmpty()) Boot(false, false, null) else try {
            api.boot(url)
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            error = err.message
            Boot(false, false, null)
        }
    }

    val gate = routeGate(boot)
    when (gate) {
        Gate.Loading -> Text("Loading Conclave…", Modifier.padding(40.dp), color = Web.muted)
        Gate.Admin, Gate.SignIn -> key(gate) {
            AuthScreen(api, url, { url = it }, gate == Gate.Admin, error) { boot = it; error = null }
        }
        Gate.Setup, Gate.Profile, Gate.Ready -> {
            BackHandler(gate == Gate.Ready && nav.canGoBack, nav::pop)
            Shell(api, requireNotNull(boot?.account), nav, gate == Gate.Ready, installKeys) { live, workspaces, loadError, desktop, unread, refreshWorkspaces ->
                when (gate) {
                    Gate.Setup -> Coming("This computer")
                    Gate.Profile -> Page("Your profile") {
                        Text("Before you start: how should agents and other people see you?", color = Web.muted)
                        Text("Coming in A4", color = Web.muted)
                    }
                    else -> when (val screen = nav.current) {
                        Screen.Home -> HomeScreen(api, boot?.account?.displayName.orEmpty(), workspaces, loadError, unread, nav) { ws ->
                            refreshWorkspaces()
                            nav.push(Screen.Space(ws))
                        }
                        is Screen.Global -> if (screen.destination == Destination.Sessions) {
                            SessionsScreen(api, { nav.push(Screen.Terminal(it)) }, nav::pop, nav::signedOut)
                        } else Coming(screen.destination.title)
                        is Screen.Space -> key(screen.ws.id) { WorkspaceScreen(api, live, screen, nav, desktop, requireNotNull(boot?.account), refreshWorkspaces) }
                        is Screen.WorkspaceSettings -> key(screen.ws.id) {
                            WorkspaceScreen(api, live, Screen.Space(screen.ws, screen.channel), nav, desktop, requireNotNull(boot?.account), refreshWorkspaces, settings = true)
                        }
                        is Screen.MeetingRoom -> key(screen.id) { MeetingScreen(api, live, screen.ws, screen.id, nav) }
                        is Screen.NewMeeting -> NewMeetingScreen(api, screen.ws, screen.channel, nav)
                        is Screen.Terminal -> key(screen.session.id) { TerminalScreen(api, screen.session, nav::pop, nav::signedOut) }
                        Screen.Support -> Coming("Support")
                        Screen.Search -> Coming("Search this workspace", "A3")
                        Screen.NewWorkspace -> NewWorkspaceScreen(api, nav, { ws ->
                            refreshWorkspaces()
                            nav.replace(Screen.Space(ws))
                        })
                        Screen.Jump -> Coming("Jump to a channel or DM", "A3")
                    }
                }
            }
        }
    }
}
