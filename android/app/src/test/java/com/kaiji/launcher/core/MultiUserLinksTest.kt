package com.kaiji.launcher.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * U6 (.goal/SPEC-needs-you-activity.md §3): the Control UI's multi-user entrance needs no Kotlin
 * change — the launcher keeps the page's localStorage per gateway origin (the remembered user
 * lives there), seeds only its own identity key, and its native connection is a device, not a
 * Control UI user. These tests pin that contract so a future launcher change cannot quietly
 * break the remembered user or the deep links into a named user's conversation.
 */
class MultiUserLinksTest {
    private val remote: GatewayProfile = run {
        val setupCode = requireNotNull(
            SetupCodeDecoder.decode(
                java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
                    """{"url":"wss://box.ts.net","bootstrapToken":"b"}""".toByteArray(Charsets.UTF_8),
                ),
            ),
        )
        ProfileCodec.fromSetupCode(setupCode, deviceToken = "dev-1", scopes = DeviceAuth.OPERATOR_SCOPES, nowMs = 1L)
    }

    @Test
    fun aNamedControlUiUsersSessionKeyRidesInTheFragmentEncoded() {
        // A notification deep link into a named user's main conversation (U2: agent:<bot>:ui:<id>)
        // is encoded the same way as the legacy operator's agent:main:main.
        val url = GatewayLinks.pageFor(remote, sessionKey = "agent:main:ui:kaiji")
        assertEquals("https://box.ts.net/#token=dev-1&session=agent%3Amain%3Aui%3Akaiji", url)
        assertFalse(GatewayLinks.logSafe(url).contains("dev-1"))
        assertEquals("https://box.ts.net/", GatewayLinks.logSafe(url))
    }

    @Test
    fun theIdentitySeedKeyIsNotTheRememberedControlUiUser() {
        // The seed page writes only the device identity; the Control UI's remembered user
        // (ui/src/domain/ui-user.ts, localStorage key "kaijibot.uiUser") is a different key and is
        // never cleared or overwritten by the launcher (domStorageEnabled = true, nothing clears it).
        assertEquals("kaijibot-device-identity-v1", GatewayLinks.IDENTITY_STORAGE_KEY)
        assertFalse(GatewayLinks.IDENTITY_STORAGE_KEY == "kaijibot.uiUser")
        // The seed page is a blank document on the gateway's own origin — it runs no Control UI
        // code and touches no storage key of its own.
        assertTrue(GatewayLinks.seedUrl(remote.pageUrl).startsWith(remote.pageUrl))
    }

    @Test
    fun theNativeConnectFrameCarriesNoControlUiUser() {
        // The launcher's native connection is a device (notifications/attention), not a Control UI
        // user: its connect params stay without `user`, which the gateway accepts as the legacy
        // identity when multi-user is on (U2: absent user → legacy operator).
        val identity = DeviceIdentityCodec.generate()
        val frame = GatewayFrames.buildConnectFrame(
            ConnectInput(
                identity = identity,
                auth = GatewayAuth.DeviceToken("dev-1"),
                nonce = "n",
                signedAtMs = 1L,
                displayName = "KaijiBot Android",
                appVersion = "1.0",
            ),
        )
        assertFalse(frame.getJSONObject("params").has("user"))
    }

    @Test
    fun helloOkWithTheMultiUserUserFieldStillParses() {
        // U2 added an optional `user` object to hello-ok. The launcher's parser reads only what it
        // uses (auth, features.methods) and ignores the new field, so the native connection keeps
        // working against a multi-user gateway unchanged.
        val frame = JSONObject()
            .put("type", "res")
            .put("id", GatewayFrames.CONNECT_REQUEST_ID)
            .put("ok", true)
            .put(
                "payload",
                JSONObject()
                    .put(
                        "auth",
                        JSONObject()
                            .put("deviceToken", "dev-1")
                            .put("scopes", JSONArray(listOf("operator.read", "operator.write"))),
                    )
                    .put(
                        "features",
                        JSONObject().put("methods", JSONArray(listOf("attention.list", "ui.users.list"))),
                    )
                    .put("user", JSONObject().put("id", "kaiji").put("name", "凯继")),
            )
        val result = GatewayFrames.parseConnectResponse(frame)
        assertTrue(result is GatewayFrames.ConnectResult.Ok)
        val ok = result as GatewayFrames.ConnectResult.Ok
        assertEquals("dev-1", ok.deviceToken)
        assertEquals(listOf("operator.read", "operator.write"), ok.scopes)
        assertEquals(listOf("attention.list", "ui.users.list"), ok.helloMethods)
    }
}
