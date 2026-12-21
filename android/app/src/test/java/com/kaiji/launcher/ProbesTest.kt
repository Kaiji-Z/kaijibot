package com.kaiji.launcher

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProbesTest {
    @Test
    fun theWholeFragmentInjectionStillYieldsTheToken() {
        val html =
            """<html><head><script>if(location.hash.indexOf("token=")===-1){location.hash="token=smoke-token-1";}</script></head></html>"""
        assertEquals("smoke-token-1", LocalProbe.sharedTokenIn(html))
    }

    @Test
    fun theMergedHashInjectionYieldsTheToken() {
        // spec 9.6: the token is merged into existing hash params so `#session=` survives.
        val html =
            """<html><head><script>if(location.hash.indexOf("token=")===-1){var h=new URLSearchParams(location.hash.slice(1));h.set("token","smoke-token-2");location.hash=h.toString();}</script></head></html>"""
        assertEquals("smoke-token-2", LocalProbe.sharedTokenIn(html))
    }

    @Test
    fun aPageWithoutAnInjectionYieldsNull() {
        assertNull(LocalProbe.sharedTokenIn("<html><head></head></html>"))
        assertNull(
            LocalProbe.sharedTokenIn(
                """<script>var h=new URLSearchParams(location.hash.slice(1));location.hash=h.toString();</script>""",
            ),
        )
    }
}
