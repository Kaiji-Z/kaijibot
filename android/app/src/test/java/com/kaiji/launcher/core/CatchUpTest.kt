package com.kaiji.launcher.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CatchUpTest {
    private fun historyEntry(id: String, timestamp: Long, sessionKey: String = "s") = requireNotNull(
        ChatEvents.fromHistoryMessage(
            sessionKey,
            JSONObject(
                """{"role":"assistant","content":[{"type":"text","text":"$id"}],"timestamp":$timestamp,""" +
                    """"__kaijibot":{"id":"$id"}}""",
            ),
        ),
    )

    private fun liveEvent(text: String, timestamp: Long, sessionKey: String = "s") = requireNotNull(
        ChatEvents.fromChatEvent(
            JSONObject(
                """{"state":"final","sessionKey":"$sessionKey",""" +
                    """"message":{"role":"assistant","content":[{"type":"text","text":"$text"}],"timestamp":$timestamp}}""",
            ),
        ),
    )

    private fun ctx(seen: SeenMessages = SeenMessages(), foreground: Boolean = false) =
        NotifyContext(foreground, true, true, "webchat", seen)

    @Test
    fun catchUpNotifiesTheNewestFewNewerThanTheBaseline() {
        val history = (1..9).map { historyEntry("m$it", it * 1000L) }
        val outcome = CatchUp.forSession(history, baselineMs = 2000L, ctx = ctx())
        assertEquals(listOf("m5", "m6", "m7", "m8", "m9"), outcome.notified.map { it.id })
        assertEquals(9_000L, outcome.latestMessageMs)
    }

    @Test
    fun theFirstConnectionOnlyRecordsABaseline() {
        val seen = SeenMessages()
        val history = listOf(historyEntry("a", 1000L), historyEntry("b", 2000L))
        val outcome = CatchUp.forSession(history, baselineMs = 0L, ctx = ctx(seen = seen))
        assertTrue(outcome.notified.isEmpty())
        // and the history is marked seen, so it is never replayed later
        assertTrue(CatchUp.forSession(history, baselineMs = 500L, ctx = ctx(seen = seen)).notified.isEmpty())
        assertEquals(2_000L, outcome.latestMessageMs)
    }

    @Test
    fun aMessageThatArrivedLiveIsNotReplayedAfterAReconnect() {
        val seen = SeenMessages()
        // P6: the live event carries no transcript id
        val live = liveEvent(text = "smoke-p6", timestamp = 3000L)
        assertNull(live.id)
        assertEquals(NotifyDecision.NOTIFY, NotifyPolicy.decideLive(live, ctx(seen = seen)))
        CatchUp.markLive(live, seen)

        // P7: the reconnect sees the same message in the history, now with an id, plus a newer one
        val history = listOf(
            historyEntry("older", 1000L),
            historyEntry("msg-p6-id", 3000L),
            historyEntry("msg-p7-id", 4000L),
        )
        val outcome = CatchUp.forSession(history, baselineMs = 2000L, ctx = ctx(seen = seen))
        assertEquals(listOf("msg-p7-id"), outcome.notified.map { it.id })
        // and nothing is left to replay on the next reconnect
        assertTrue(CatchUp.forSession(history, baselineMs = 2000L, ctx = ctx(seen = seen)).notified.isEmpty())
    }

    @Test
    fun theBaselineMovesToTheLaterOfNowAndTheNewestMessage() {
        assertEquals(5_000L, CatchUp.nextBaseline(previousMs = 1_000L, nowTs = 5_000L, latestMessageMs = 4_000L))
        assertEquals(7_000L, CatchUp.nextBaseline(previousMs = 1_000L, nowTs = 5_000L, latestMessageMs = 7_000L))
        assertEquals(1_000L, CatchUp.nextBaseline(previousMs = 1_000L, nowTs = null, latestMessageMs = null))
    }

    @Test
    fun notifyStateRoundTripsThroughStorage() {
        val state = NotifyState(baselineMs = 42L, seenKeys = listOf("id:a", "ev:s|7", "id:b"))
        val restored = NotifyStateCodec.fromJson(NotifyStateCodec.toJson(state))
        assertEquals(state, restored)
        val seen = NotifyStateCodec.seenOf(restored)
        assertFalse(seen.add("id:a"))
        assertTrue(seen.add("id:c"))
        assertEquals(listOf("id:a", "ev:s|7", "id:b", "id:c"), seen.snapshot())
        assertEquals(NotifyState(), NotifyStateCodec.fromJson("not json"))
        assertEquals(NotifyState(), NotifyStateCodec.fromJson(null))
    }
}
