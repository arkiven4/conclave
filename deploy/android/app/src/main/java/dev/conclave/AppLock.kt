package dev.conclave

import android.app.KeyguardManager
import android.content.Context
import android.content.SharedPreferences
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

private const val PREF_APP_LOCK = "app_lock_enabled"

internal fun isAppLockEnabled(prefs: SharedPreferences): Boolean = prefs.getBoolean(PREF_APP_LOCK, false)

internal fun setAppLockEnabled(prefs: SharedPreferences, enabled: Boolean) {
    prefs.edit().putBoolean(PREF_APP_LOCK, enabled).apply()
}

internal fun canUseDeviceLock(context: Context): Boolean {
    val km = context.getSystemService(KeyguardManager::class.java) ?: return false
    return km.isDeviceSecure
}

@Suppress("DEPRECATION") // setDeviceCredentialAllowed is required on minSdk 29 (Android 10)
internal fun promptDeviceUnlock(
    activity: ComponentActivity,
    onUnlocked: () -> Unit,
    onError: (String) -> Unit,
) {
    val prompt = BiometricPrompt.Builder(activity)
        .setTitle("Unlock Conclave")
        .setSubtitle("Verify your identity to continue")
        .setDeviceCredentialAllowed(true)
        .build()
    prompt.authenticate(
        CancellationSignal(),
        activity.mainExecutor,
        object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) {
                onUnlocked()
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                onError(errString?.toString() ?: "Authentication cancelled")
            }
        },
    )
}

@Composable
internal fun AppLockScreen(error: String?, onUnlockClick: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("Conclave is locked", color = Web.text)
        if (!error.isNullOrBlank()) Text(error, color = Web.error)
        Button(onClick = onUnlockClick) { Text("Unlock") }
    }
}
