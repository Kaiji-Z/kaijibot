package com.kaiji.launcher.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationsTest {
    private fun event(
        state: String = "final",
        role: String = "assistant",
        text: String = "smoke injected insight",
        sessionKey: String = "agent:main:main",
        timestamp: Long = 1797586411532L,
    ) = JSONObject(
        """{"runId":"inject-9e181886","sessionKey":"$sessionKey","seq":0,"state":"$state",""" +
            """"message":{"role":"$role","content":[{"type":"text","text":"$text"}],"timestamp":$timestamp,"stopReason":"stop"}}""",
    )

    private fun historyEntry(id: String, text: String = "later reply", timestamp: Long = 1797586500000L) = JSONObject(
        """{"role":"assistant","content":[{"type":"text","text":"$text"}],"timestamp":$timestamp,""" +
            """"stopReason":"stop","__kaijibot":{"id":"$id","seq":1}}""",
    )

    private fun ctx(
        foreground: Boolean = false,
        enabled: Boolean = true,
        suppress: Boolean = true,
        lastChannel: String? = "webchat",
        seen: SeenMessages = SeenMessages(),
    ) = NotifyContext(foreground, enabled, suppress, lastChannel, seen)

    @Test
    fun aFinalAssistantTextBecomesAMessage() {
        val message = ChatEvents.fromChatEvent(event())
        requireNotNull(message)
        assertEquals("agent:main:main", message.sessionKey)
        assertEquals("smoke injected insight", message.text)
        assertEquals(1797586411532L, message.timestampMs)
        assertNull(message.id)
        assertEquals("ev:agent:main:main|1797586411532", message.key)
    }

    @Test
    fun aChatEventCarriesItsRunIdForTheAttentionSkip() {
        // T6.1 K1: the reply-notification skip needs the run off the event envelope; history
        // entries have none.
        assertEquals("inject-9e181886", requireNotNull(ChatEvents.fromChatEvent(event())).runId)
        assertNull(requireNotNull(ChatEvents.fromHistoryMessage("agent:main:main", historyEntry("x"))).runId)
    }

    @Test
    fun anythingElseIsIgnored() {
        assertNull(ChatEvents.fromChatEvent(event(state = "delta")))
        assertNull(ChatEvents.fromChatEvent(event(role = "user")))
        assertNull(ChatEvents.fromChatEvent(event(text = "   ")))
        assertNull(ChatEvents.fromChatEvent(JSONObject("""{"state":"final"}""")))
    }

    @Test
    fun historyEntriesCarryTheirTranscriptId() {
        val message = ChatEvents.fromHistoryMessage("agent:main:main", historyEntry("9e181886"))
        requireNotNull(message)
        assertEquals("9e181886", message.id)
        assertEquals("id:9e181886", message.key)
    }

    @Test
    fun liveDecisionTable() {
        assertEquals(NotifyDecision.NOTIFY, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx()))
        assertEquals(NotifyDecision.SKIP_APP_IN_FOREGROUND, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx(foreground = true)))
        assertEquals(NotifyDecision.SKIP_DISABLED, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx(enabled = false)))
        assertEquals(NotifyDecision.SKIP_CHAT_APP_ALREADY_DELIVERED, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx(lastChannel = "feishu")))
        assertEquals(NotifyDecision.SKIP_CHAT_APP_ALREADY_DELIVERED, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx(lastChannel = "wechat")))
        assertEquals(NotifyDecision.NOTIFY, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx(lastChannel = null)))
        assertEquals(NotifyDecision.NOTIFY, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx(lastChannel = "cli")))
        assertEquals(NotifyDecision.NOTIFY, NotifyPolicy.decideLive(requireNotNull(ChatEvents.fromChatEvent(event())), ctx(lastChannel = "feishu", suppress = false)))
    }

    @Test
    fun theSameLiveEventIsNotifiedOnce() {
        val seen = SeenMessages()
        val message = requireNotNull(ChatEvents.fromChatEvent(event()))
        assertEquals(NotifyDecision.NOTIFY, NotifyPolicy.decideLive(message, ctx(seen = seen)))
        assertEquals(NotifyDecision.SKIP_ALREADY_SEEN, NotifyPolicy.decideLive(message, ctx(seen = seen)))
    }

    @Test
    fun aMessageSeenWhileInForegroundIsNotReplayedLater() {
        val seen = SeenMessages()
        val message = requireNotNull(ChatEvents.fromChatEvent(event()))
        assertEquals(NotifyDecision.SKIP_APP_IN_FOREGROUND, NotifyPolicy.decideLive(message, ctx(foreground = true, seen = seen)))
        assertEquals(NotifyDecision.SKIP_ALREADY_SEEN, NotifyPolicy.decideLive(message, ctx(seen = seen)))
    }

    @Test
    fun catchUpReturnsOnlyNewerUnseenMessages() {
        val history = listOf(
            requireNotNull(ChatEvents.fromHistoryMessage("s", historyEntry("old", timestamp = 1000L))),
            requireNotNull(ChatEvents.fromHistoryMessage("s", historyEntry("edge", timestamp = 2000L))),
            requireNotNull(ChatEvents.fromHistoryMessage("s", historyEntry("new", timestamp = 3000L))),
        )
        val picked = NotifyPolicy.catchUp(history, sinceMs = 2000L, ctx = ctx())
        assertEquals(listOf("new"), picked.map { it.id })
    }

    @Test
    fun catchUpIsCappedAndMarkedSeen() {
        val history = (1..9).map { requireNotNull(ChatEvents.fromHistoryMessage("s", historyEntry("m$it", timestamp = it * 1000L))) }
        val seen = SeenMessages()
        val picked = NotifyPolicy.catchUp(history, sinceMs = 0L, ctx = ctx(seen = seen), maxCount = 5)
        assertEquals(5, picked.size)
        // oldest first: m5..m9 are the newest five
        assertEquals(listOf("m5", "m6", "m7", "m8", "m9"), picked.map { it.id })
        assertTrue(NotifyPolicy.catchUp(history, sinceMs = 0L, ctx = ctx(seen = seen)).isEmpty())
    }

    @Test
    fun catchUpStaysSilentWhenDisabledOrInForeground() {
        val history = listOf(requireNotNull(ChatEvents.fromHistoryMessage("s", historyEntry("new", timestamp = 3000L))))
        assertTrue(NotifyPolicy.catchUp(history, 0L, ctx(enabled = false)).isEmpty())
        val seen = SeenMessages()
        assertTrue(NotifyPolicy.catchUp(history, 0L, ctx(foreground = true, seen = seen)).isEmpty())
        // marked seen while the user was looking: no replay later
        assertTrue(NotifyPolicy.catchUp(history, 0L, ctx(seen = seen)).isEmpty())
    }

    @Test
    fun lastChannelIsReadFromASessionsListRow() {
        assertEquals("feishu", ChatEvents.lastChannelOf(JSONObject("""{"key":"agent:main:main","lastChannel":"feishu"}""")))
        assertNull(ChatEvents.lastChannelOf(JSONObject("""{"key":"agent:main:main"}""")))
    }

    @Test
    fun seenKeysAreBounded() {
        val seen = SeenMessages(capacity = 10)
        (1..50).forEach { assertTrue(seen.add("k$it")) }
        // only the newest ten keys are remembered
        assertFalse(seen.add("k50"))
        assertFalse(seen.add("k41"))
        assertTrue(seen.add("k1")) // evicted, counts as new again
    }
}
