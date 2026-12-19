package com.kaiji.launcher.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReachabilityTest {
    @Test
    fun anyAnswerBelowFiveHundredMeansTheGatewayIsThere() {
        assertTrue(Reachability.statusCountsAsReachable(200))
        // A remote peer is asked for credentials on /api/status (loopback bypasses token auth).
        // The host still answered, so the network path works and Tailscale is up.
        assertTrue(Reachability.statusCountsAsReachable(401))
        assertTrue(Reachability.statusCountsAsReachable(403))
        assertTrue(Reachability.statusCountsAsReachable(302))
    }

    @Test
    fun aGatewayThatFailsToServeCountsAsUnreachable() {
        assertFalse(Reachability.statusCountsAsReachable(500))
        assertFalse(Reachability.statusCountsAsReachable(502))
        assertFalse(Reachability.statusCountsAsReachable(503))
        // No HTTP answer at all.
        assertFalse(Reachability.statusCountsAsReachable(-1))
    }
}
