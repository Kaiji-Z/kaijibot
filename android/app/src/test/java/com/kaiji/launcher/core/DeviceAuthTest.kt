package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The vectors were produced by Node's crypto (Ed25519, RFC 8032 test-1 seed) with the
 * exact payload the gateway's buildDeviceAuthPayloadV3 builds. A passing test proves
 * the Kotlin signer is byte-compatible with what the gateway verifies.
 */
class DeviceAuthTest {
    private val identity = DeviceIdentityCodec.fromParts(
        publicKey = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
        privateKey = "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A",
    )
    private val deviceId = "21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9"

    private val bootstrapPayload =
        "v3|$deviceId|kaijibot-android|backend|operator|operator.admin,operator.read,operator.write," +
            "operator.approvals,operator.pairing|1797586400000|bootstrap-TESTTOKEN_123|" +
            "11111111-2222-3333-4444-555555555555|android|android"
    private val bootstrapSignature =
        "PlYNeGquFSdrmZ7UQ8-LxInOAxQ01u4DKYTfZz_9WyugzzOEqMR8_aZ6A7gh0K3iMdYCKNzLuxbAzsgl0UvUCg"

    private val deviceTokenPayload =
        "v3|$deviceId|kaijibot-android|backend|operator|operator.admin,operator.read,operator.write," +
            "operator.approvals,operator.pairing|1797586500123|device-TOKEN_xyz-987|" +
            "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee|android|android"
    private val deviceTokenSignature =
        "u7_9O6RO9BkytSmrnKLnnJOSyxJKpavI5EkwGAatRRUPI6T5GkIHMRjp-7NN24w8NuQcokSE0bqEY81Kets9Dg"

    @Test
    fun deviceIdIsSha256HexOfTheRawPublicKey() {
        assertEquals(deviceId, identity.deviceId)
        assertEquals(64, identity.deviceId.length)
    }

    @Test
    fun buildsTheV3PayloadExactlyLikeTheGateway() {
        val payload = DeviceAuth.buildPayloadV3(
            identity = identity,
            clientId = "kaijibot-android",
            clientMode = "backend",
            role = "operator",
            scopes = DeviceAuth.OPERATOR_SCOPES,
            signedAtMs = 1797586400000L,
            token = "bootstrap-TESTTOKEN_123",
            nonce = "11111111-2222-3333-4444-555555555555",
            platform = "android",
            deviceFamily = "android",
        )
        assertEquals(bootstrapPayload, payload)
    }

    @Test
    fun signsTheNodeVectors() {
        assertEquals(bootstrapSignature, DeviceAuth.sign(identity, bootstrapPayload))
        assertEquals(deviceTokenSignature, DeviceAuth.sign(identity, deviceTokenPayload))
    }

    @Test
    fun verifiesAndRejectsTampering() {
        assertTrue(DeviceAuth.verify(identity.publicKey, deviceTokenPayload, deviceTokenSignature))
        assertFalse(DeviceAuth.verify(identity.publicKey, deviceTokenPayload + "x", deviceTokenSignature))
        assertFalse(DeviceAuth.verify(identity.publicKey, deviceTokenPayload, bootstrapSignature))
    }

    @Test
    fun aMissingTokenSignsAsAnEmptyField() {
        val withoutToken = DeviceAuth.buildPayloadV3(
            identity, "kaijibot-android", "backend", "operator", DeviceAuth.OPERATOR_SCOPES,
            1797586400000L, null, "11111111-2222-3333-4444-555555555555", "android", "android",
        )
        assertEquals(
            bootstrapPayload.replace("|bootstrap-TESTTOKEN_123|", "||"),
            withoutToken,
        )
    }

    @Test
    fun platformAndDeviceFamilyAreTrimmedAndAsciiLowercased() {
        assertEquals("android", DeviceAuth.normalizeMetadata("  Android "))
        assertEquals("pixel 9", DeviceAuth.normalizeMetadata("PIXEL 9"))
    }

    @Test
    fun generatedIdentitiesRoundTripAndVerify() {
        val generated = DeviceIdentityCodec.generate()
        val payload = "v3|probe"
        val signature = DeviceAuth.sign(generated, payload)
        assertEquals(64, DeviceIdentityCodec.b64urlDecode(signature).size)
        assertTrue(DeviceAuth.verify(generated.publicKey, payload, signature))
        assertEquals(
            generated.deviceId,
            DeviceIdentityCodec.fromParts(generated.publicKey, generated.privateKey).deviceId,
        )
        assertNotEquals(generated.deviceId, DeviceIdentityCodec.generate().deviceId)
    }

    @Test
    fun scopesAreExactlyTheControlUiSet() {
        assertEquals(
            listOf("operator.admin", "operator.read", "operator.write", "operator.approvals", "operator.pairing"),
            DeviceAuth.OPERATOR_SCOPES,
        )
    }
}
