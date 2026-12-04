package dev.conclave

import android.util.Base64
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal data class ServerPublicKey(
    val keyId: String,
    val publicKeySpki: ByteArray,
    val expiresAt: Long,
)

/**
 * Application-layer payload & auth header encryption (ECDH P-256 + HKDF-SHA256 + AES-256-GCM).
 * Protects passwords, device tokens, and API keys when connecting over plain HTTP on a LAN.
 */
internal class PayloadCrypto(private val http: OkHttpClient) {
    private val lock = Any()
    private val rng = SecureRandom()
    private var cachedBase: String? = null
    private var cachedKey: ServerPublicKey? = null

    fun clearCache() = synchronized(lock) {
        cachedBase = null
        cachedKey = null
    }

    /** Fetch or return cached server public key; returns null only if server lacks the endpoint (404). */
    fun serverKey(base: String): ServerPublicKey? {
        val normalized = base.trimEnd('/')
        synchronized(lock) {
            val existing = cachedKey
            if (cachedBase == normalized && existing != null && System.currentTimeMillis() + 60_000L < existing.expiresAt) {
                return existing
            }
        }
        val req = Request.Builder().url("$normalized/api/crypto/public-key").build()
        val fetched = http.newCall(req).execute().use { res ->
            if (res.code == 404) return null
            if (!res.isSuccessful) error("Key exchange failed (HTTP ${res.code})")
            val data = JSONObject(res.body.string()).getJSONObject("data")
            ServerPublicKey(
                keyId = data.getString("keyId"),
                publicKeySpki = Base64.decode(data.getString("publicKeySpki"), Base64.DEFAULT),
                expiresAt = data.getLong("expiresAt"),
            )
        }
        synchronized(lock) {
            cachedBase = normalized
            cachedKey = fetched
        }
        return fetched
    }

    fun encryptEnvelope(plaintext: ByteArray, key: ServerPublicKey): JSONObject {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"), rng)
        val epkPair = kpg.generateKeyPair()

        val serverPub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(key.publicKeySpki))
        val ka = KeyAgreement.getInstance("ECDH")
        ka.init(epkPair.private)
        ka.doPhase(serverPub, true)
        val shared = ka.generateSecret()

        val aesKey = hkdfSha256(shared, "conclave-payload-v1:${key.keyId}".toByteArray(StandardCharsets.UTF_8), 32)
        val iv = ByteArray(12).also { rng.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(aesKey, "AES"), GCMParameterSpec(128, iv))
        val ct = cipher.doFinal(plaintext)

        return JSONObject()
            .put("v", 1)
            .put("keyId", key.keyId)
            .put("epk", Base64.encodeToString(epkPair.public.encoded, Base64.NO_WRAP))
            .put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
            .put("ct", Base64.encodeToString(ct, Base64.NO_WRAP))
    }

    fun encryptAuthHeader(authValue: String, key: ServerPublicKey): String {
        val json = encryptEnvelope(authValue.toByteArray(StandardCharsets.UTF_8), key).toString()
        return Base64.encodeToString(json.toByteArray(StandardCharsets.UTF_8), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    fun encryptJsonBody(body: JSONObject, key: ServerPublicKey): String =
        JSONObject().put("_enc", encryptEnvelope(body.toString().toByteArray(StandardCharsets.UTF_8), key)).toString()

    private fun hkdfSha256(ikm: ByteArray, info: ByteArray, length: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(ByteArray(32), "HmacSHA256"))
        val prk = mac.doFinal(ikm)

        mac.init(SecretKeySpec(prk, "HmacSHA256"))
        mac.update(info)
        mac.update(byteArrayOf(1))
        val okm = mac.doFinal()
        return okm.copyOf(length)
    }
}
