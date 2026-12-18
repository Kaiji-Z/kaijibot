package com.kaiji.launcher.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayFramesTest {
    private val identity = DeviceIdentityCodec.fromParts(
        publicKey = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
        privateKey = "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A",
    )

    private fun frame(auth: GatewayAuth, nonce: String, signedAtMs: Long) = GatewayFrames.buildConnectFrame(
        ConnectInput(
            identity = identity,
            auth = auth,
            nonce = nonce,
            signedAtMs = signedAtMs,
            displayName = "KaijiBot Android",
            appVersion = "1.0",
        ),
    )

    @Test
    fun connectFrameMatchesTheReferenceClientShape() {
        val frame = frame(
            GatewayAuth.BootstrapToken("bootstrap-TESTTOKEN_123"),
            "11111111-2222-3333-4444-555555555555",
            1797586400000L,
        )
        assertEquals("req", frame.str("type"))
        assertEquals("c1", frame.str("id"))
        assertEquals("connect", frame.str("method"))
        val params = frame.getJSONObject("params")
        assertEquals(3, params.getInt("minProtocol"))
        assertEquals(3, params.getInt("maxProtocol"))
        assertEquals("operator", params.str("role"))
        assertEquals(DeviceAuth.OPERATOR_SCOPES, GatewayFrames.strings(params.getJSONArray("scopes")))
        assertEquals("bootstrap-TESTTOKEN_123", params.getJSONObject("auth").str("bootstrapToken"))
        val client = params.getJSONObject("client")
        assertEquals("kaijibot-android", client.str("id"))
        assertEquals("backend", client.str("mode"))
        assertEquals("android", client.str("platform"))
        assertEquals("android", client.str("deviceFamily"))
        assertEquals("1.0", client.str("version"))
        val device = params.getJSONObject("device")
        assertEquals(identity.deviceId, device.str("id"))
        assertEquals(identity.publicKey, device.str("publicKey"))
        assertEquals(1797586400000L, device.getLong("signedAt"))
        assertEquals("11111111-2222-3333-4444-555555555555", device.str("nonce"))
        // The Node reference client produced this exact signature for these inputs.
        assertEquals(
            "PlYNeGquFSdrmZ7UQ8-LxInOAxQ01u4DKYTfZz_9WyugzzOEqMR8_aZ6A7gh0K3iMdYCKNzLuxbAzsgl0UvUCg",
            device.str("signature"),
        )
    }

    @Test
    fun authObjectCarriesOnlyTheFieldInUse() {
        val bootstrap = frame(GatewayAuth.BootstrapToken("b"), "n", 1L).getJSONObject("params").getJSONObject("auth")
        assertEquals(setOf("bootstrapToken"), bootstrap.keys().asSequence().toSet())
        val device = frame(GatewayAuth.DeviceToken("d"), "n", 1L).getJSONObject("params").getJSONObject("auth")
        assertEquals(setOf("deviceToken"), device.keys().asSequence().toSet())
        val shared = frame(GatewayAuth.SharedToken("s"), "n", 1L).getJSONObject("params").getJSONObject("auth")
        assertEquals(setOf("token"), shared.keys().asSequence().toSet())
        val none = frame(GatewayAuth.None, "n", 1L).getJSONObject("params").getJSONObject("auth")
        assertEquals(emptySet<String>(), none.keys().asSequence().toSet())
    }

    @Test
    fun aSharedIdentityClaimsThePlatformTheControlUiPageClaims() {
        // The gateway pins a paired device's metadata and asks for a new approval on any other
        // claim, so the app claims what the page claims: its platform, and no device family.
        val frame = GatewayFrames.buildConnectFrame(
            ConnectInput(
                identity = identity,
                auth = GatewayAuth.BootstrapToken("b"),
                nonce = "n",
                signedAtMs = 1L,
                displayName = "KaijiBot Android",
                appVersion = "1.0",
                platform = "Linux x86_64",
                deviceFamily = "",
            ),
        )
        val params = frame.getJSONObject("params")
        val client = params.getJSONObject("client")
        assertEquals("Linux x86_64", client.str("platform"))
        assertFalse(client.has("deviceFamily"))
        // The signature covers the same claim, normalized the way the gateway normalizes it.
        val payload = DeviceAuth.buildPayloadV3(
            identity,
            DeviceAuth.CLIENT_ID,
            DeviceAuth.CLIENT_MODE,
            DeviceAuth.ROLE,
            DeviceAuth.OPERATOR_SCOPES,
            1L,
            "b",
            "n",
            "Linux x86_64",
            "",
        )
        val signature = requireNotNull(params.getJSONObject("device").str("signature"))
        assertTrue(DeviceAuth.verify(identity.publicKey, payload, signature))
        assertFalse(DeviceAuth.verify(identity.publicKey, payload.replace("linux x86_64", "android"), signature))
    }

    @Test
    fun challengeIsRecognised() {
        val challenge = JSONObject("""{"type":"event","event":"connect.challenge","payload":{"nonce":"abc-123","ts":1}}""")
        assertEquals("abc-123", GatewayFrames.challengeNonce(challenge))
        assertNull(GatewayFrames.challengeNonce(JSONObject("""{"type":"event","event":"tick","payload":{}}""")))
        assertNull(GatewayFrames.challengeNonce(JSONObject("""{"type":"res","id":"c1","ok":true}""")))
    }

    @Test
    fun parsesHelloOk() {
        val result = GatewayFrames.parseConnectResponse(
            JSONObject(
                """{"type":"res","id":"c1","ok":true,"payload":{"type":"hello-ok","auth":{"deviceToken":"dt-1","role":"operator","scopes":["operator.read","operator.write"]}}}""",
            ),
        )
        assertEquals(GatewayFrames.ConnectResult.Ok("dt-1", listOf("operator.read", "operator.write")), result)
    }

    @Test
    fun parsesPairingRequiredWithTheRequestId() {
        val result = GatewayFrames.parseConnectResponse(
            JSONObject(
                """{"type":"res","id":"c1","ok":false,"error":{"code":"NOT_PAIRED","message":"pairing required","details":{"code":"PAIRING_REQUIRED","requestId":"60b5a51f-f0df-467a-bcf5-0260ef6343d6","reason":"not-paired"}}}""",
            ),
        )
        assertEquals(GatewayFrames.ConnectResult.PairingRequired("60b5a51f-f0df-467a-bcf5-0260ef6343d6"), result)
    }

    @Test
    fun parsesAnInvalidBootstrapToken() {
        val result = GatewayFrames.parseConnectResponse(
            JSONObject(
                """{"type":"res","id":"c1","ok":false,"error":{"code":"INVALID_REQUEST","message":"unauthorized: bootstrap token invalid or expired (scan a fresh setup code)","details":{"code":"AUTH_BOOTSTRAP_TOKEN_INVALID","authReason":"bootstrap_token_invalid"}}}""",
            ),
        )
        assertEquals(GatewayFrames.ConnectResult.BootstrapInvalid, result)
    }

    @Test
    fun parsesOtherRefusals() {
        val result = GatewayFrames.parseConnectResponse(
            JSONObject(
                """{"type":"res","id":"c1","ok":false,"error":{"code":"INVALID_REQUEST","message":"unauthorized: device token mismatch (rotate/reissue device token)","details":{"code":"AUTH_DEVICE_TOKEN_MISMATCH"}}}""",
            ),
        )
        assertEquals(
            GatewayFrames.ConnectResult.Refused("INVALID_REQUEST", "AUTH_DEVICE_TOKEN_MISMATCH", "unauthorized: device token mismatch (rotate/reissue device token)"),
            result,
        )
        assertNull(GatewayFrames.parseConnectResponse(JSONObject("""{"type":"res","id":"r1","ok":true,"payload":{}}""")))
    }

    @Test
    fun requestFrameIsWhatTheGatewayExpects() {
        val request = GatewayFrames.buildRequest("r1", "sessions.create", JSONObject().put("agentId", "main"))
        assertEquals("req", request.str("type"))
        assertEquals("r1", request.str("id"))
        assertEquals("sessions.create", request.str("method"))
        assertEquals("main", request.getJSONObject("params").str("agentId"))
        assertEquals(4, request.length())
    }
}
