package dev.conclave

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

internal suspend fun Api.boot(base: String): Boot {
    val state = serverState(base)
    val needsAdmin = state.getBoolean("needsAdmin")
    val setupDone = state.getBoolean("setupDone")
    if (needsAdmin || !loggedIn || base != baseUrl) return Boot(needsAdmin, setupDone, null)
    return try {
        val me = JSONObject(get("api/me"))
        val profile = JSONObject(get("api/conclave/profile")).optJSONObject("profile")
        Boot(false, setupDone, Account(me.getString("username"), me.optString("role") == "admin",
            profile?.optString("displayName"), profileAvatar(profile)))
    } catch (_: Unauthorized) {
        Boot(false, setupDone, null)
    }
}

@Composable
internal fun AuthScreen(
    api: Api,
    url: String,
    setUrl: (String) -> Unit,
    admin: Boolean,
    initialError: String?,
    onBoot: (Boot) -> Unit,
) {
    var user by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(initialError) }
    var probe by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val title = if (admin) "Create the admin account" else "Sign in"

    LaunchedEffect(probe) {
        val base = probe ?: return@LaunchedEffect
        try {
            val state = api.serverState(base)
            if (!busy && runCatching { api.serverUrl(url) }.getOrNull() == base && state.getBoolean("needsAdmin")) {
                setUrl(base)
                onBoot(Boot(true, state.getBoolean("setupDone"), null))
            }
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            if (!busy && runCatching { api.serverUrl(url) }.getOrNull() == base) error = err.message
        }
    }

    fun submit() {
        if (busy) return
        if (admin && password != confirm) {
            error = "The two passwords are not the same."
            return
        }
        busy = true
        error = null
        scope.launch {
            try {
                val base = api.serverUrl(url)
                val state = api.serverState(base)
                setUrl(base)
                val needsAdmin = state.getBoolean("needsAdmin")
                if (needsAdmin != admin) {
                    onBoot(Boot(needsAdmin, state.getBoolean("setupDone"), null))
                    return@launch
                }
                val username = if (admin) api.createAdmin(base, code.trim(), user.trim(), password) else user.trim()
                api.login(base, username, password)
                val next = api.boot(base)
                password = ""
                confirm = ""
                onBoot(next)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                error = err.message ?: if (admin) "Could not create the admin." else "Wrong username or password."
            } finally {
                busy = false
            }
        }
    }

    // Back from first-run setup lets the person choose a different server.
    BackHandler(admin && !busy) { onBoot(Boot(false, false, null)) }
    Box(Modifier.fillMaxSize().background(Web.surface2).imePadding().padding(24.dp), contentAlignment = Alignment.Center) {
        Surface(
            Modifier.widthIn(max = 420.dp).fillMaxWidth(),
            color = Web.surface, shape = Web.panel, shadowElevation = 4.dp,
            border = androidx.compose.foundation.BorderStroke(1.dp, Web.border),
        ) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(32.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Brand()
                Text(title, style = MaterialTheme.typography.headlineSmall)
                if (admin) Text(
                    "First run. The setup code is printed in the terminal where the Conclave server started.",
                    style = MaterialTheme.typography.bodyLarge, color = Web.muted,
                )
                error?.let { ErrorBanner(it) }
                if (!admin) AuthField(
                    "Server URL", url, { probe = null; setUrl(it) }, KeyboardType.Uri, enabled = !busy,
                    onBlur = { if (!busy) probe = runCatching { api.serverUrl(url) }.getOrNull() },
                )
                if (admin) AuthField("Setup code", code, { code = it }, enabled = !busy)
                AuthField("Username", user, { user = it }, hint = if (admin) "Lowercase letters, digits, - or _." else null, enabled = !busy)
                val ready = if (admin) code.isNotBlank() && user.isNotBlank() && password.length >= 10 && confirm.isNotEmpty()
                    else url.isNotBlank() && user.isNotBlank() && password.isNotEmpty()
                AuthField("Password", password, { password = it }, KeyboardType.Password,
                    hint = if (admin) "At least 10 characters." else null, enabled = !busy,
                    onSubmit = if (!admin && ready) ::submit else null)
                if (admin) AuthField("Password again", confirm, { confirm = it }, KeyboardType.Password,
                    enabled = !busy, onSubmit = if (ready) ::submit else null)
                Button(::submit, Modifier.fillMaxWidth().height(40.dp), enabled = ready && !busy, shape = Web.control) {
                    Text(if (busy) if (admin) "Creating…" else "Signing in…" else if (admin) "Create admin" else title)
                }
            }
        }
    }
}

@Composable
private fun AuthField(
    label: String,
    value: String,
    change: (String) -> Unit,
    type: KeyboardType = KeyboardType.Text,
    hint: String? = null,
    enabled: Boolean,
    onSubmit: (() -> Unit)? = null,
    onBlur: (() -> Unit)? = null,
) {
    var focused by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label)
        BasicTextField(
            value, change,
            Modifier.fillMaxWidth().onFocusChanged {
                val blurred = focused && !it.isFocused
                focused = it.isFocused
                if (blurred) onBlur?.invoke()
            }.semantics { contentDescription = label },
            enabled = enabled, singleLine = true, textStyle = webText(15).copy(color = Web.text),
            cursorBrush = SolidColor(Web.accent),
            visualTransformation = if (type == KeyboardType.Password) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(keyboardType = type, imeAction = if (onSubmit == null) ImeAction.Next else ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { onSubmit?.invoke() }),
            decorationBox = { inner ->
                Box(
                    Modifier.fillMaxWidth().height(40.dp)
                        .border(if (focused) 2.dp else 1.dp, if (focused) Web.accent else Web.borderStrong, Web.control)
                        .padding(horizontal = 12.dp),
                    contentAlignment = Alignment.CenterStart,
                ) { inner() }
            },
        )
        hint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Web.muted) }
    }
}

@Composable
internal fun ErrorBanner(message: String) {
    Text(
        message, color = Web.errorInk,
        modifier = Modifier.fillMaxWidth().background(Web.errorFill, Web.control)
            .border(1.dp, Web.errorStroke, Web.control).padding(horizontal = 12.dp, vertical = 10.dp),
    )
}
