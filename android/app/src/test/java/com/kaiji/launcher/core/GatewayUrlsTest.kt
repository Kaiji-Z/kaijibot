package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class GatewayUrlsTest {
    @Test
    fun pageUrlKeepsHostPortAndPath() {
        assertEquals("https://box.tail1234.ts.net/", wsUrlToPageUrl("wss://box.tail1234.ts.net"))
        assertEquals("https://box.tail1234.ts.net/", wsUrlToPageUrl("wss://box.tail1234.ts.net/"))
        assertEquals("http://127.0.0.1:18799/", wsUrlToPageUrl("ws://127.0.0.1:18799"))
        assertEquals("https://box.ts.net/kaijibot/", wsUrlToPageUrl("wss://box.ts.net/kaijibot"))
    }

    @Test
    fun wsUrlIsTheInverse() {
        assertEquals("wss://box.ts.net", pageUrlToWsUrl("https://box.ts.net/"))
        assertEquals("ws://127.0.0.1:18798", pageUrlToWsUrl("http://127.0.0.1:18798/"))
        for (ws in listOf("wss://box.ts.net", "ws://127.0.0.1:18799")) {
            assertEquals(ws, pageUrlToWsUrl(wsUrlToPageUrl(ws)))
        }
    }

    @Test
    fun rejectsUrlsWithQueryOrFragmentAndUnknownSchemes() {
        assertThrows(IllegalArgumentException::class.java) { wsUrlToPageUrl("https://box.ts.net/#token=x") }
        assertThrows(IllegalArgumentException::class.java) { wsUrlToPageUrl("ftp://box.ts.net") }
        assertThrows(IllegalArgumentException::class.java) { wsUrlToPageUrl("wss://") }
    }

    @Test
    fun hostStripsSchemeAndPort() {
        assertEquals("box.ts.net", hostOf("wss://box.ts.net/"))
        assertEquals("127.0.0.1:18799", hostOf("ws://127.0.0.1:18799"))
    }
}
