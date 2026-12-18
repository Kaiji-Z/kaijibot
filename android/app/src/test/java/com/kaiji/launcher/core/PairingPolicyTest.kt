package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingPolicyTest {
    @Test
    fun aQrWithoutItsOwnExpiryGetsTenMinutesFromTheScan() {
        assertEquals(600_000L, PairingPolicy.deadlineMs(startedAtMs = 0L, expiresAtMs = null))
        assertEquals(1_000L + 600_000L, PairingPolicy.deadlineMs(startedAtMs = 1_000L, expiresAtMs = null))
    }

    @Test
    fun theQrsOwnExpiryWinsWhenItHasOne() {
        assertEquals(500L, PairingPolicy.deadlineMs(startedAtMs = 1_000L, expiresAtMs = 500L))
        // a zero / absent expiry does not cut the attempt short
        assertEquals(1_000L + 600_000L, PairingPolicy.deadlineMs(startedAtMs = 1_000L, expiresAtMs = 0L))
    }

    @Test
    fun theAttemptTimesOutAtTheDeadline() {
        val started = 100_000L
        assertFalse(PairingPolicy.isExpired(started, nowMs = started + 599_999L, expiresAtMs = null))
        assertTrue(PairingPolicy.isExpired(started, nowMs = started + 600_000L, expiresAtMs = null))
    }

    @Test
    fun theApprovalCommandNamesTheRequest() {
        assertEquals("kaijibot devices approve req-1", PairingPolicy.approvalCommand("req-1"))
        assertEquals("kaijibot devices approve <requestId>", PairingPolicy.approvalCommand(null))
        assertEquals("kaijibot devices approve <requestId>", PairingPolicy.approvalCommand(" "))
        assertEquals(3_000L, PairingPolicy.RETRY_DELAY_MS)
    }
}
