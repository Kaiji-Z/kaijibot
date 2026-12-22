package com.kaiji.launcher.core

import org.bouncycastle.math.ec.rfc8032.Ed25519

/**
 * Device-auth signing, byte-identical to the gateway's `buildDeviceAuthPayloadV3`
 * (src/gateway/device-auth.ts) so the signature a Node reference client produced for
 * the same inputs can be replayed as a unit test.
 */
object DeviceAuth {
    const val CLIENT_ID = "kaijibot-android"
    const val CLIENT_MODE = "backend"
    const val ROLE = "operator"
    const val PLATFORM = "android"
    const val DEVICE_FAMILY = "android"
    private const val SIGNATURE_BYTES = 64

    /** Exactly what the Control UI asks for (ui/src/gateway/gateway.ts CONTROL_UI_OPERATOR_SCOPES). */
    val OPERATOR_SCOPES: List<String> = listOf(
        "operator.admin",
        "operator.read",
        "operator.write",
        "operator.approvals",
        "operator.pairing",
    )

    /** The gateway trims and ASCII-lowercases platform / deviceFamily before signing. */
    fun normalizeMetadata(value: String): String =
        value.trim().map { if (it in 'A'..'Z') it.lowercaseChar() else it }.joinToString("")

    @Suppress("LongParameterList")
    fun buildPayloadV3(
        identity: DeviceIdentity,
        clientId: String,
        clientMode: String,
        role: String,
        scopes: List<String>,
        signedAtMs: Long,
        token: String?,
        nonce: String,
        platform: String,
        deviceFamily: String,
    ): String = listOf(
        "v3",
        identity.deviceId,
        clientId,
        clientMode,
        role,
        scopes.joinToString(","),
        signedAtMs.toString(),
        token ?: "",
        nonce,
        normalizeMetadata(platform),
        normalizeMetadata(deviceFamily),
    ).joinToString("|")

    fun sign(identity: DeviceIdentity, payload: String): String {
        val message = payload.toByteArray(Charsets.UTF_8)
        val signature = ByteArray(SIGNATURE_BYTES)
        // sign(sk, skOff, m, mOff, mLen, sig, sigOff): the public key is derived from the seed.
        Ed25519.sign(
            DeviceIdentityCodec.b64urlDecode(identity.privateKey), 0,
            message, 0, message.size,
            signature, 0,
        )
        return DeviceIdentityCodec.b64url(signature)
    }

    fun verify(publicKey: String, payload: String, signature: String): Boolean {
        val message = payload.toByteArray(Charsets.UTF_8)
        return Ed25519.verify(
            DeviceIdentityCodec.b64urlDecode(signature), 0,
            DeviceIdentityCodec.b64urlDecode(publicKey), 0,
            message, 0, message.size,
        )
    }
}
