package com.kaiji.launcher.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class SetupCodeTest {
    private fun code(json: String): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray(Charsets.UTF_8))

    @Test
    fun decodesAKaijiBotQrPayload() {
        val decoded = SetupCodeDecoder.decode(
            code("""{"url":"wss://box.tail1234.ts.net","bootstrapToken":"tok_ABC-123"}"""),
        )
        requireNotNull(decoded)
        assertEquals("wss://box.tail1234.ts.net", decoded.gatewayWsUrl)
        assertEquals("tok_ABC-123", decoded.bootstrapToken)
        assertEquals("https://box.tail1234.ts.net/", decoded.pageUrl)
        assertNull(decoded.expiresAtMs)
        assertFalse(decoded.isExpired)
    }

    @Test
    fun decodesAPairQrPayloadWithExpiry() {
        val decoded = SetupCodeDecoder.decode(
            code("""{"url":"ws://127.0.0.1:18798","bootstrapToken":"tok","expiresAtMs":1797587000000}"""),
        )
        requireNotNull(decoded)
        assertEquals("http://127.0.0.1:18798/", decoded.pageUrl)
        assertEquals(1797587000000L, decoded.expiresAtMs)
    }

    @Test
    fun acceptsPaddingWhitespaceAndPlainBase64Characters() {
        // `kaijibot qr --json` prints the code on its own line; scanners may hand over padded or standard base64.
        val padded = Base64.getUrlEncoder().encodeToString(
            """{"url":"wss://box.ts.net","bootstrapToken":"tok"}""".toByteArray(Charsets.UTF_8),
        )
        val decoded = SetupCodeDecoder.decode("  $padded\n")
        requireNotNull(decoded)
        assertEquals("wss://box.ts.net", decoded.gatewayWsUrl)
        val standard = Base64.getEncoder().encodeToString(
            """{"url":"wss://box.ts.net","bootstrapToken":"a+b/c="}""".toByteArray(Charsets.UTF_8),
        )
        val decodedStandard = SetupCodeDecoder.decode(standard.replace('+', '-').replace('/', '_'))
        requireNotNull(decodedStandard)
        assertEquals("a+b/c=", decodedStandard.bootstrapToken)
    }

    @Test
    fun rejectsGarbageAndForeignQrCodes() {
        assertNull(SetupCodeDecoder.decode(""))
        assertNull(SetupCodeDecoder.decode("not base64 !!"))
        assertNull(SetupCodeDecoder.decode(code("""{"url":"https://example.com"}""")))
        assertNull(SetupCodeDecoder.decode(code("""{"bootstrapToken":"tok"}""")))
        assertNull(SetupCodeDecoder.decode(code("""{"url":"ftp://box","bootstrapToken":"tok"}""")))
        assertNull(SetupCodeDecoder.decode("https://example.com/some/other/qr"))
    }

    @Test
    fun expiryIsHonored() {
        val expired = SetupCode("wss://box.ts.net", "tok", expiresAtMs = System.currentTimeMillis() - 1)
        assertTrue(expired.isExpired)
    }

    @Test
    fun jsonShapeMatchesWhatTheGatewayIssues() {
        // Mirrors src/pairing/setup-code.ts encodePairingSetupCode: JSON of {url, bootstrapToken}.
        val payload = JSONObject().put("url", "ws://127.0.0.1:18799").put("bootstrapToken", "boot-xyz")
        val encoded = JSONObject(payload.toString())
        val decoded = SetupCodeDecoder.decode(
            java.util.Base64.getUrlEncoder().withoutPadding()
                .encodeToString(encoded.toString().toByteArray(Charsets.UTF_8)),
        )
        requireNotNull(decoded)
        assertEquals("boot-xyz", decoded.bootstrapToken)
    }
}
