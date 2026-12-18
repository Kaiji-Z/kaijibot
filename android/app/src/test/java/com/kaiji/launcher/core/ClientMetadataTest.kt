package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ClientMetadataTest {
    @Test
    fun webViewPlatformIsDecodedFromTheJsonLiteralEvaluateJavascriptReturns() {
        assertEquals("Linux x86_64", ClientMetadata.decodeWebViewPlatform("\"Linux x86_64\""))
        assertEquals("Linux armv8l", ClientMetadata.decodeWebViewPlatform("\"Linux armv8l\""))
        assertEquals("a\"b", ClientMetadata.decodeWebViewPlatform("\" a\\\"b \""))
    }

    @Test
    fun missingOrBrokenReadsHaveNoValue() {
        assertNull(ClientMetadata.decodeWebViewPlatform(null))
        assertNull(ClientMetadata.decodeWebViewPlatform(""))
        assertNull(ClientMetadata.decodeWebViewPlatform("null"))
        assertNull(ClientMetadata.decodeWebViewPlatform("\"   \""))
        assertNull(ClientMetadata.decodeWebViewPlatform("{\"platform\":\"Linux x86_64\"}"))
    }

    @Test
    fun thePageClaimsNoDeviceFamilyAndUnreadPlatformsFallBackToAndroid() {
        assertEquals("", ClientMetadata.NO_DEVICE_FAMILY)
        assertEquals("android", ClientMetadata.FALLBACK_PLATFORM)
        assertEquals("android", ClientMetadata.decodeWebViewPlatform("null") ?: ClientMetadata.FALLBACK_PLATFORM)
    }
}
