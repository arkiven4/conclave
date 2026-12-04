package dev.conclave

import android.content.Context
import android.content.Intent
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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private var focused by mutableStateOf(false)
    private var unlocked by mutableStateOf(true)
    private var lockError by mutableStateOf<String?>(null)
    private var chatDestination by mutableStateOf<ChatDestination?>(null)
    private var shellKeys: ((KeyEvent) -> Boolean)? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        receiveChat(intent)
        val prefs = getSharedPreferences("conclave", Context.MODE_PRIVATE)
        val api = Api(prefs)
        if (isAppLockEnabled(prefs) && canUseDeviceLock(this)) {
            unlocked = false
        }
        setContent {
            ConclaveTheme {
                Surface(Modifier.fillMaxSize()) {
                    Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing)) {
                        if (!unlocked) {
                            AppLockScreen(lockError) {
                                promptDeviceUnlock(this@MainActivity, {
                                    lockError = null
                                    unlocked = true
                                }, { lockError = it })
                            }
                        } else {
                            App(api, focused, chatDestination, { chatDestination = null }) { shellKeys = it }
                        }
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        focused = true
    }

    override fun onPause() {
        focused = false
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receiveChat(intent)
    }

    private fun receiveChat(intent: Intent) {
        if (intent.action != OPEN_CHAT) return
        val parts = intent.data?.pathSegments ?: return
        if (parts.size != 3) return
        chatDestination = ChatDestination(intent.getStringExtra("server").orEmpty(), intent.getStringExtra("user").orEmpty(),
            parts[0], parts[1], parts[2], intent.getStringExtra("thread"))
        intent.action = null
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        if (event.action == KeyEvent.ACTION_DOWN && shellKeys?.invoke(event) == true) true
        else super.dispatchKeyEvent(event)
}

@Composable
private fun App(api: Api, focused: Boolean, destination: ChatDestination?, consumeDestination: () -> Unit, installKeys: (((KeyEvent) -> Boolean)?) -> Unit) {
    var boot by remember { mutableStateOf<Boot?>(null) }
    var url by remember { mutableStateOf(api.baseUrl) }
    var error by remember { mutableStateOf<String?>(null) }
    val context = androidx.compose.ui.platform.LocalContext.current
    val nav = remember {
        Nav {
            context.getSystemService(android.app.NotificationManager::class.java)?.cancelAll()
            consumeDestination()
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

    fun profileChanged(profile: JSONObject, finishSetup: Boolean = false) {
        val current = boot ?: return
        val account = current.account ?: return
        boot = current.copy(setupDone = current.setupDone || finishSetup,
            account = account.copy(displayName = profile.getString("displayName"), avatar = profileAvatar(profile)))
    }

    val gate = routeGate(boot)
    when (gate) {
        Gate.Loading -> Text("Loading Conclave…", Modifier.padding(40.dp), color = Web.muted)
        Gate.Admin, Gate.SignIn -> key(gate) {
            AuthScreen(api, url, { url = it }, gate == Gate.Admin, error) { boot = it; error = null }
        }
        Gate.Setup, Gate.Profile, Gate.Ready -> {
            BackHandler(gate == Gate.Ready && nav.canGoBack, nav::pop)
            val account = requireNotNull(boot?.account)
            val density = LocalDensity.current
            val zoom = remember(api, api.appearanceRevision) { api.deviceText("textZoom")?.toFloatOrNull() ?: 1f }
            CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale * zoom)) {
                Shell(api, account, nav, gate == Gate.Ready && nav.current != Screen.Setup, installKeys, focused, destination, consumeDestination) { live, workspaces, loadError, desktop, unread, refreshWorkspaces ->
                    when (gate) {
                        Gate.Setup -> SetupWizard(api, nav, account) { profileChanged(it, finishSetup = true) }
                        Gate.Profile -> Page("Your profile") {
                            Text("Before you start: how should agents and other people see you?", color = Web.muted)
                            ProfileForm(api, nav, account, "Save and continue") { profileChanged(it) }
                        }
                        else -> when (val screen = nav.current) {
                            Screen.Home -> HomeScreen(api, boot?.account?.displayName.orEmpty(), workspaces, loadError, unread, nav)
                            is Screen.Global -> key(screen.destination) {
                                when (screen.destination) {
                                    Destination.Activity -> ActivityPage(api, nav, live, workspaces.orEmpty())
                                    Destination.Tasks -> TaskBoard(api, nav, live, workspaces.orEmpty())
                                    Destination.Agents -> AgentsPage(api, nav, workspaces.orEmpty(), null, focused)
                                    Destination.Skills -> SkillsPage(api, nav, live)
                                    Destination.Learning -> LearningPage(api, nav)
                                    Destination.Usage -> UsagePage(api, nav, live)
                                    Destination.Computers -> ComputersPage(api, nav, workspaces.orEmpty(), boot?.account?.admin == true)
                                    Destination.Sessions -> SessionsScreen(api, nav)
                                    Destination.Settings -> SettingsScreen(api, nav, account, focused) { profileChanged(it) }
                                }
                            }
                            is Screen.AgentDetail -> AgentsPage(api, nav, workspaces.orEmpty(), screen.id, focused)
                            is Screen.Space, is Screen.WorkspaceSettings -> {
                                val space = if (screen is Screen.WorkspaceSettings) Screen.Space(screen.ws, screen.channel)
                                    else screen as Screen.Space
                                key(space.ws.id) {
                                    WorkspaceScreen(api, live, space, nav, desktop, account, refreshWorkspaces,
                                        settings = screen is Screen.WorkspaceSettings)
                                }
                            }
                            is Screen.MeetingRoom -> key(screen.id) { MeetingScreen(api, live, screen.ws, screen.id, nav, focused) }
                            is Screen.NewMeeting -> NewMeetingScreen(api, screen.ws, screen.channel, nav)
                            is Screen.Terminal -> key(screen.session.id) {
                                val state = workData(nav, api, screen.session.id, poll = 5000L) {
                                    api.sessions().find { it.id == screen.session.id } ?: screen.session
                                }
                                val session = state.value ?: screen.session
                                var restart by remember { mutableStateOf(0) }
                                key(restart) {
                                    TerminalScreen(api, session, nav::pop, nav::signedOut, controls = {
                                        SessionActions(api, nav, session, nav::pop) { restart++; state.reload() }
                                    })
                                }
                            }
                            Screen.Support -> SupportScreen(api, nav, focused)
                            Screen.Setup -> SetupWizard(api, nav, account) {
                                profileChanged(it, finishSetup = true)
                                nav.allWorkspaces()
                            }
                            Screen.NewWorkspace -> NewWorkspaceScreen(api, nav, { ws ->
                                refreshWorkspaces()
                                nav.replace(Screen.Space(ws))
                            })
                        }
                    }
                }
            }
        }
    }
}
