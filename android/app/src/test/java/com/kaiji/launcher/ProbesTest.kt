package com.kaiji.launcher

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The on-phone shared token is a TEXT contract with the gateway's index-page injection
 * (spec §2.6 #6; the script lives in `src/gateway/control-ui.ts`, `serveResolvedIndexHtml`).
 * These literals mirror that script: change them together.
 */
class ProbesTest {
    @Test
    fun theCurrentInjectionYieldsTheToken() {
        // The plain-open line plus the deep-link merge, as the gateway prints them today.
        val html =
            """<html><head><script>if(location.hash.indexOf("token=")===-1){if(location.hash){var h=new URLSearchParams(location.hash.slice(1));h.set("token","tok-abc123");location.hash=h.toString();}else{location.hash="token=tok-abc123";}}</script></head></html>"""
        assertEquals("tok-abc123", LocalProbe.sharedTokenIn(html))
    }

    @Test
    fun gatewaysBeforeTheHashMergeStillYieldTheToken() {
        // Older gateways assign the whole fragment; published launchers scrape only this line.
        val html =
            """<html><head><script>if(location.hash.indexOf("token=")===-1){location.hash="token=smoke-token-1";}</script></head></html>"""
        assertEquals("smoke-token-1", LocalProbe.sharedTokenIn(html))
    }

    @Test
    fun theMergedHashOnlyShapeYieldsTheToken() {
        // A gateway that merged without keeping the plain-open line (never released).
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
