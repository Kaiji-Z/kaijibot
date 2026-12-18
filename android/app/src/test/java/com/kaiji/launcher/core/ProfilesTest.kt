package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfilesTest {
    private val code = requireNotNull(
        SetupCodeDecoder.decode(
            java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
                """{"url":"wss://box.tail1234.ts.net","bootstrapToken":"boot-1"}""".toByteArray(Charsets.UTF_8),
            ),
        ),
    )

    @Test
    fun aPairedGatewayBecomesAProfile() {
        val profile = ProfileCodec.fromSetupCode(code, deviceToken = "dev-1", scopes = DeviceAuth.OPERATOR_SCOPES, nowMs = 42L)
        assertEquals("wss://box.tail1234.ts.net", profile.wsUrl)
        assertEquals("https://box.tail1234.ts.net/", profile.pageUrl)
        assertEquals("box.tail1234.ts.net", profile.host)
        assertEquals("dev-1", profile.deviceToken)
        assertEquals(42L, profile.pairedAtMs)
        assertEquals(36, profile.id.length)
        assertTrue(profile.notifyEnabled)
        assertTrue(profile.suppressWhenChatAppDelivers)
    }

    @Test
    fun roundTripsThroughStorage() {
        val profiles = listOf(
            ProfileCodec.fromSetupCode(code, "dev-1", DeviceAuth.OPERATOR_SCOPES, 42L).copy(notifyEnabled = false),
            ProfileCodec.fromSetupCode(code.copy(gatewayWsUrl = "ws://127.0.0.1:18798"), "dev-2", listOf("operator.read"), 7L),
        )
        val restored = ProfileCodec.decodeAll(ProfileCodec.encodeAll(profiles))
        assertEquals(profiles, restored)
    }

    @Test
    fun corruptStorageYieldsNothingInsteadOfCrashing() {
        assertTrue(ProfileCodec.decodeAll(null).isEmpty())
        assertTrue(ProfileCodec.decodeAll("").isEmpty())
        assertTrue(ProfileCodec.decodeAll("not json").isEmpty())
        assertTrue(ProfileCodec.decodeAll("""[{"id":"x"}]""").isEmpty())
        assertTrue(ProfileCodec.decodeAll("""[{"id":"x","wsUrl":"ftp://nope","deviceToken":"t"}]""").isEmpty())
    }

    @Test
    fun olderEntriesWithoutTheTogglesKeepTheDefaults() {
        val restored = ProfileCodec.decodeAll(
            """[{"id":"x","wsUrl":"wss://box.ts.net","deviceToken":"t","scopes":["operator.read"],"pairedAtMs":1,"lastOpenedAtMs":2}]""",
        )
        assertEquals(1, restored.size)
        assertTrue(restored.single().notifyEnabled)
        assertTrue(restored.single().suppressWhenChatAppDelivers)
    }
}
