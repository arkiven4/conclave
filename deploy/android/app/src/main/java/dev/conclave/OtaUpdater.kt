package dev.conclave

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

internal data class AppVersionInfo(val versionCode: Int, val versionName: String)

internal data class OtaRelease(
    val versionCode: Int,
    val versionName: String,
    val sha256: String,
    val sizeBytes: Long,
    val releaseNotes: String,
    val uploadedAt: Long,
)

internal sealed interface OtaState {
    data object Idle : OtaState
    data object Checking : OtaState
    data object UpToDate : OtaState
    data class Available(val release: OtaRelease) : OtaState
    data class NeedsPermission(val release: OtaRelease) : OtaState
    data class Downloading(val release: OtaRelease, val bytes: Long, val total: Long) : OtaState
    data class Installing(val release: OtaRelease) : OtaState
    data object Installed : OtaState
    data class Failed(val message: String, val release: OtaRelease? = null) : OtaState
}

internal object OtaUpdater {
    var state by mutableStateOf<OtaState>(OtaState.Idle)
        internal set

    var dismissedVersionCode by mutableStateOf<Int?>(null)
        private set

    fun dismissBanner(versionCode: Int) {
        dismissedVersionCode = versionCode
    }

    fun currentVersion(context: Context): AppVersionInfo {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        return AppVersionInfo(info.longVersionCode.toInt(), info.versionName.orEmpty().ifEmpty { "0.0.0" })
    }

    internal fun parseRelease(obj: JSONObject): OtaRelease? {
        val code = obj.optInt("versionCode", 0)
        val name = obj.optString("versionName", "")
        val sha = obj.optString("sha256", "")
        if (code <= 0 || name.isEmpty() || sha.isEmpty()) return null
        return OtaRelease(
            versionCode = code,
            versionName = name,
            sha256 = sha,
            sizeBytes = obj.optLong("sizeBytes", 0L),
            releaseNotes = obj.optString("releaseNotes", ""),
            uploadedAt = obj.optLong("uploadedAt", 0L),
        )
    }

    fun onServerUpdate(context: Context, payload: JSONObject) {
        val release = parseRelease(payload) ?: return
        val current = currentVersion(context)
        if (release.versionCode > current.versionCode) {
            if (dismissedVersionCode != release.versionCode) dismissedVersionCode = null
            state = OtaState.Available(release)
        }
    }

    suspend fun check(api: Api, context: Context, silent: Boolean = false) {
        if (state is OtaState.Downloading || state is OtaState.Installing) return
        if (!silent) state = OtaState.Checking
        runCatching {
            val raw = api.get("api/android/version")
            if (raw == "null") null else parseRelease(JSONObject(raw))
        }.onSuccess { release ->
            val current = currentVersion(context)
            state = when {
                release != null && release.versionCode > current.versionCode -> OtaState.Available(release)
                silent -> if (state is OtaState.Available) state else OtaState.Idle
                else -> OtaState.UpToDate
            }
        }.onFailure { err ->
            if (!silent) state = OtaState.Failed(err.message ?: "Failed to check for updates")
        }
    }

    fun openInstallPermissionSettings(context: Context) {
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
            data = Uri.parse("package:${context.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    suspend fun downloadAndInstall(api: Api, context: Context, release: OtaRelease) {
        if (!context.packageManager.canRequestPackageInstalls()) {
            state = OtaState.NeedsPermission(release)
            openInstallPermissionSettings(context)
            return
        }

        val otaDir = File(context.cacheDir, "ota").apply { mkdirs() }
        val apkFile = File(otaDir, "conclave-update.apk")
        if (apkFile.exists()) apkFile.delete()

        state = OtaState.Downloading(release, 0L, release.sizeBytes)
        try {
            api.downloadWithProgress(
                "api/android/apk",
                onProgress = { bytes, total ->
                    state = OtaState.Downloading(release, bytes, if (total > 0) total else release.sizeBytes)
                },
            ) { apkFile.outputStream() }

            val actualHash = withContext(Dispatchers.IO) { sha256Hex(apkFile) }
            if (!actualHash.equals(release.sha256, ignoreCase = true)) {
                apkFile.delete()
                state = OtaState.Failed("Downloaded APK checksum mismatch.", release)
                return
            }

            state = OtaState.Installing(release)
            withContext(Dispatchers.IO) { commitPackageInstallerSession(context, apkFile) }
            apkFile.delete()
        } catch (err: Exception) {
            apkFile.delete()
            if (err is Unauthorized) throw err
            state = OtaState.Failed(err.message ?: "Update failed", release)
        }
    }

    private fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(32 * 1024)
        file.inputStream().use { input ->
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun commitPackageInstallerSession(context: Context, apkFile: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val sessionId = installer.createSession(params)
        val session = installer.openSession(sessionId)
        try {
            session.openWrite("conclave-update", 0, apkFile.length()).use { out ->
                apkFile.inputStream().use { input -> input.copyTo(out) }
                session.fsync(out)
            }
            val flags = if (Build.VERSION.SDK_INT >= 31) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val pendingIntent = PendingIntent.getBroadcast(
                context,
                sessionId,
                Intent(context, OtaInstallReceiver::class.java).setAction(ACTION_INSTALL_RESULT),
                flags,
            )
            session.commit(pendingIntent.intentSender)
        } catch (err: Throwable) {
            session.abandon()
            throw err
        } finally {
            session.close()
        }
    }

    internal const val ACTION_INSTALL_RESULT = "dev.conclave.OTA_INSTALL_RESULT"
}

class OtaInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(confirm)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                OtaUpdater.state = OtaState.Installed
            }
            else -> {
                val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                    ?.takeIf { it.isNotBlank() } ?: "Installation failed (status $status)"
                val release = (OtaUpdater.state as? OtaState.Installing)?.release
                OtaUpdater.state = OtaState.Failed(msg, release)
            }
        }
    }
}
