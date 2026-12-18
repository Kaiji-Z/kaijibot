package com.kaiji.launcher.core

import org.bouncycastle.crypto.generators.Ed25519KeyPairGenerator
import org.bouncycastle.crypto.params.Ed25519KeyGenerationParameters
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * Ed25519 device identity in the gateway's wire format: raw 32-byte keys as base64url
 * without padding; deviceId = sha256 hex of the raw public key. This is exactly the
 * format the Control UI stores under `kaijibot-device-identity-v1`, so one identity
 * can be shared between the native client and the in-app WebView.
 */
data class DeviceIdentity(val deviceId: String, val publicKey: String, val privateKey: String)

object DeviceIdentityCodec {
    fun generate(random: SecureRandom = SecureRandom()): DeviceIdentity {
        val generator = Ed25519KeyPairGenerator()
        generator.init(Ed25519KeyGenerationParameters(random))
        val keyPair = generator.generateKeyPair()
        val privateKey = (keyPair.private as Ed25519PrivateKeyParameters).encoded
        val publicKey = (keyPair.public as Ed25519PublicKeyParameters).encoded
        return DeviceIdentity(
            deviceId = deviceIdFor(b64url(publicKey)),
            publicKey = b64url(publicKey),
            privateKey = b64url(privateKey),
        )
    }

    fun fromParts(publicKey: String, privateKey: String): DeviceIdentity =
        DeviceIdentity(deviceId = deviceIdFor(publicKey), publicKey = publicKey, privateKey = privateKey)

    fun deviceIdFor(publicKey: String): String = hex(sha256(b64urlDecode(publicKey)))

    fun b64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun b64urlDecode(text: String): ByteArray = Base64.getUrlDecoder().decode(text)

    fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

    private fun hex(bytes: ByteArray): String =
        bytes.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
}
