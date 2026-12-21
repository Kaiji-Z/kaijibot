package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayLinksTest {
    private val remote: GatewayProfile
    private val unpaired: GatewayProfile

    init {
        val setupCode = requireNotNull(
            SetupCodeDecoder.decode(
                java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
                    """{"url":"wss://box.ts.net","bootstrapToken":"b"}""".toByteArray(Charsets.UTF_8),
                ),
            ),
        )
        remote = ProfileCodec.fromSetupCode(setupCode, deviceToken = "dev-1", scopes = DeviceAuth.OPERATOR_SCOPES, nowMs = 1L)
        unpaired = ProfileCodec.fromAddress("wss://box.ts.net", nowMs = 5L)
    }

    @Test
    fun aPairedGatewayOpensWithItsTokenInTheFragmentOnly() {
        val url = GatewayLinks.pageFor(remote, sessionKey = "agent:main:main")
        assertEquals("https://box.ts.net/#token=dev-1&session=agent%3Amain%3Amain", url)
        assertFalse(url.substringBefore('#').contains("dev-1"))
        // A paired gateway always carries its token: it is how the page authenticates.
        assertEquals("https://box.ts.net/#token=dev-1", GatewayLinks.pageFor(remote))
    }

    @Test
    fun anAttentionDeepLinkAppendsTheEncodedIdAfterTheSession() {
        // T6.1 K2: `attention=<id>` rides in the fragment next to `session=`; the UI routes it to
        // the inbox (deep-link.ts step 3).
        assertEquals(
            "https://box.ts.net/#token=dev-1&attention=att-9",
            GatewayLinks.pageFor(remote, attentionId = "att-9"),
        )
        assertEquals(
            "https://box.ts.net/#token=dev-1&session=agent%3Amain%3Amain&attention=att%3A9",
            GatewayLinks.pageFor(remote, sessionKey = "agent:main:main", attentionId = "att:9"),
        )
        assertEquals("https://box.ts.net/#token=dev-1", GatewayLinks.pageFor(remote, attentionId = null))
    }

    @Test
    fun theOpenDeeplinkLogLineKeepsItsSmokeContract() {
        // §2.6 #9: `OPEN_DEEPLINK profile=… session=…` is what scripts/launcher-smoke.sh greps;
        // K4 allows only a trailing ` attention=<id>`, and a plain opening logs no line.
        fun line(profileId: String, sessionKey: String?, attentionId: String?): String? =
            GatewayLinks.deeplinkLogFields(profileId, sessionKey, attentionId)
                ?.joinToString(" ", prefix = "OPEN_DEEPLINK ") { (key, value) -> "$key=$value" }
        assertEquals("OPEN_DEEPLINK profile=p1 session=agent:main:main", line("p1", "agent:main:main", null))
        assertEquals("OPEN_DEEPLINK profile=p1 session=agent:main:main attention=att:9", line("p1", "agent:main:main", "att:9"))
        assertEquals("OPEN_DEEPLINK profile=p1 attention=att-1", line("p1", null, "att-1"))
        assertNull(line("p1", null, null))
    }

    @Test
    fun aNotificationDeepLinkForTheOnPhoneGatewayCarriesThePageOverride() {
        // The service follows the actual on-phone page (a smoke run serves it off 18799);
        // the deep link must not fall back to the default port (round-4 P11 defect).
        assertEquals(
            "http://127.0.0.1:18799/",
            GatewayLinks.notificationLocalPageUrl("local", "http://127.0.0.1:18799/"),
        )
        assertNull(GatewayLinks.notificationLocalPageUrl("local", null))
        assertNull(GatewayLinks.notificationLocalPageUrl("p1", "https://box.ts.net/"))
    }

    @Test
    fun theOnPhoneGatewayOpensWithoutAToken() {
        val local = GatewayLinks.localProfile()
        assertEquals("local", local.id)
        assertEquals("http://127.0.0.1:18789/", local.pageUrl)
        assertEquals("ws://127.0.0.1:18789", local.wsUrl)
        assertFalse(local.isPaired)
        assertEquals("http://127.0.0.1:18789/", GatewayLinks.pageFor(local))
        assertEquals("http://127.0.0.1:18789/#session=agent%3Amain", GatewayLinks.pageFor(local, "agent:main"))
    }

    @Test
    fun logLinesNeverCarryTheFragment() {
        assertEquals("https://box.ts.net/", GatewayLinks.logSafe("https://box.ts.net/#token=dev-1"))
        assertEquals("https://box.ts.net", GatewayLinks.originOf("https://box.ts.net/"))
        assertEquals("http://127.0.0.1:18798", GatewayLinks.originOf("http://127.0.0.1:18798/"))
        assertEquals("http://127.0.0.1:18798/__launcher_seed__", GatewayLinks.seedUrl("http://127.0.0.1:18798/"))
    }

    @Test
    fun theSeedNavigationLandsOnTheBlankPageOrOnWhateverTheServiceWorkerServedUnderIt() {
        val page = "http://127.0.0.1:18798/"
        // The blank page itself.
        assertTrue(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/__launcher_seed__"))
        assertTrue(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/__launcher_seed__#x"))
        // Once the Control UI's service worker controls the origin it serves the app there, and
        // the app's router rewrites the address before the page finishes loading.
        assertTrue(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/__launcher_seed__/chat?session=agent%3Amain%3Amain"))
        assertTrue(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/__launcher_seed__?x=1"))
        // The real page's own address never counts.
        assertFalse(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/"))
        assertFalse(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/#token=dev-1"))
        assertFalse(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/chat"))
        // Nor does a look-alike path, another port, or another origin.
        assertFalse(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18798/__launcher_seed__x"))
        assertFalse(GatewayLinks.isSeedDocument(page, "http://127.0.0.1:18799/__launcher_seed__"))
        assertFalse(GatewayLinks.isSeedDocument(page, "https://evil.example/__launcher_seed__"))
    }

    @Test
    fun manualAddressesAcceptSecureGatewayUrlsOnly() {
        assertEquals("wss://box.ts.net", ManualEntry.normalizeWsUrl("  https://box.ts.net/  "))
        assertEquals("wss://box.ts.net:8443/ws", ManualEntry.normalizeWsUrl("wss://box.ts.net:8443/ws"))
        assertNull(ManualEntry.normalizeWsUrl("http://box.ts.net"))
        assertNull(ManualEntry.normalizeWsUrl("ws://127.0.0.1:18799"))
        assertNull(ManualEntry.normalizeWsUrl("box.ts.net"))
        assertNull(ManualEntry.normalizeWsUrl("https://user:pass@box.ts.net"))
        assertNull(ManualEntry.normalizeWsUrl("https://box.ts.net?x=1#token=leak"))
        assertNull(ManualEntry.normalizeWsUrl("https://"))
    }

    @Test
    fun aGatewaySavedByAddressOnlyIsNotPairedAndSurvivesStorage() {
        assertFalse(unpaired.isPaired)
        assertEquals("https://box.ts.net/", unpaired.pageUrl)
        assertEquals("https://box.ts.net/", GatewayLinks.pageFor(unpaired))

        val restored = ProfileCodec.decodeAll(ProfileCodec.encodeAll(listOf(unpaired, remote)))
        assertEquals(listOf(unpaired, remote), restored)
        assertFalse(restored[0].isPaired)
        assertTrue(restored[1].isPaired)
        // records without a ws URL are still dropped
        assertTrue(ProfileCodec.decodeAll("""[{"id":"x","deviceToken":"t"}]""").isEmpty())
    }
}
