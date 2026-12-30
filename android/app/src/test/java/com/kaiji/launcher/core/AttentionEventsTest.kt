package com.kaiji.launcher.core

import com.kaiji.launcher.service.NotificationService
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * T6.1 K1–K5: the attention event decision table, the capability probe, the foreground
 * suppression, the withdraw parse and the log contract. The gateway payload shapes come from
 * `src/gateway/protocol/schema/attention.ts`.
 */
class AttentionEventsTest {
    private fun payload(
        id: String = "att-1",
        kind: String = "question",
        status: String = "open",
        reason: String = "added",
        detail: String = "\"question\":\"把端口改成 18796 吗？\",\"questionId\":\"q1\"",
    ) = JSONObject(
        """{"item":{"id":"$id","kind":"$kind","status":"$status","createdAtMs":1,"updatedAtMs":2,""" +
            """"detail":{"kind":"$kind",$detail}},"reason":"$reason"}""",
    )

    @Test
    fun capabilityProbeBothOutcomes() {
        assertTrue(AttentionEvents.gatewayNotifiesAttention(listOf("sessions.list", "attention.list", "health")))
        assertFalse(AttentionEvents.gatewayNotifiesAttention(listOf("sessions.list", "health")))
        assertFalse(AttentionEvents.gatewayNotifiesAttention(emptyList()))
    }

    @Test
    fun anOpenAddedNotifyItemBecomesASignal() {
        val item = requireNotNull(AttentionEvents.addedItem(payload()))
        assertEquals("att-1", item.id)
        assertEquals("question", item.kind)
        assertEquals("把端口改成 18796 吗？", item.text)
        assertNull(item.runId)
    }

    @Test
    fun updatedResolvedOrUnknownKindsAreIgnored() {
        assertNull(AttentionEvents.addedItem(payload(reason = "updated")))
        assertNull(AttentionEvents.addedItem(payload(status = "acknowledged")))
        assertNull(AttentionEvents.addedItem(payload(status = "resolved")))
        assertNull(AttentionEvents.addedItem(payload(kind = "future.thing")))
        assertNull(AttentionEvents.addedItem(JSONObject("""{"reason":"added"}""")))
    }

    @Test
    fun everyShippedKindNotifiesAndCarriesItsTextAndRunId() {
        assertEquals("rm -rf /tmp/x", AttentionEvents.addedItem(payload(kind = "approval.exec", detail = "\"command\":\"rm -rf /tmp/x\""))!!.text)
        val done = requireNotNull(AttentionEvents.addedItem(payload(kind = "run.done", detail = "\"preview\":\"输出：ok\",\"runId\":\"r-9\"")))
        assertEquals("输出：ok", done.text)
        assertEquals("r-9", done.runId)
        assertEquals("出错了", AttentionEvents.addedItem(payload(kind = "run.error", detail = "\"errorMessage\":\"出错了\""))!!.text)
        // `handoff.done` has no preview in the gateway schema; the text is the target bot.
        assertEquals("writer", requireNotNull(AttentionEvents.addedItem(payload(kind = "handoff.done", detail = "\"toAgentId\":\"writer\",\"runId\":\"r-9\""))).text)
        assertEquals("r-9", requireNotNull(AttentionEvents.addedItem(payload(kind = "handoff.done", detail = "\"toAgentId\":\"writer\",\"runId\":\"r-9\""))).runId)
        assertEquals(AttentionEvents.NOTIFY_KINDS.size, 7)
    }

    /**
     * N5 (.goal/SPEC-needs-you-activity.md §3): the lock screen says 「KaijiBot 需要你」 and
     * nothing of the item — not the command, the question or the error — whatever the kind.
     * The notification itself keeps its text; the public version is what a locked screen shows.
     */
    @Test
    fun lockScreenVersionNamesTheBotAndNothingOfTheItem() {
        val command = requireNotNull(AttentionEvents.addedItem(payload(kind = "approval.exec", detail = "\"command\":\"rm -rf /tmp/x\"")))
        val question = requireNotNull(AttentionEvents.addedItem(payload()))
        val error = requireNotNull(AttentionEvents.addedItem(payload(kind = "run.error", detail = "\"errorMessage\":\"token sk-abc123 rejected\"")))
        val handoff = requireNotNull(AttentionEvents.addedItem(payload(kind = "handoff.done", detail = "\"toAgentId\":\"writer\",\"runId\":\"r-9\"")))
        for (item in listOf(command, question, error, handoff)) {
            val public = AttentionEvents.lockScreenVersion(item)
            assertEquals("KaijiBot", public.title)
            assertEquals("需要你", public.text)
            assertFalse(public.text.contains(item.text))
            assertFalse(public.title.contains(item.text))
        }
    }

    @Test
    fun settledItemsWithdrawTheirNotification() {
        assertEquals("att-1", AttentionEvents.withdrawnItemId(payload(reason = "acknowledged")))
        assertEquals("att-1", AttentionEvents.withdrawnItemId(payload(reason = "resolved")))
        assertEquals("att-1", AttentionEvents.withdrawnItemId(payload(reason = "removed")))
        assertNull(AttentionEvents.withdrawnItemId(payload(reason = "added")))
        assertNull(AttentionEvents.withdrawnItemId(payload(reason = "updated")))
    }

    @Test
    fun foregroundAndDisabledSuppressAttentionNotifications() {
        val item = requireNotNull(AttentionEvents.addedItem(payload()))
        assertEquals(
            NotifyDecision.SKIP_APP_IN_FOREGROUND,
            NotifyPolicy.decideAttention(item, NotifyContext(true, true, true, null)),
        )
        assertEquals(
            NotifyDecision.SKIP_DISABLED,
            NotifyPolicy.decideAttention(item, NotifyContext(false, false, true, null)),
        )
        assertEquals(
            NotifyDecision.NOTIFY,
            NotifyPolicy.decideAttention(item, NotifyContext(false, true, true, null)),
        )
    }

    @Test
    fun itemNotificationIdsAreStableAndPrefixedApartFromMessageKeys() {
        assertEquals(AttentionEvents.notificationId("att-1"), AttentionEvents.notificationId("att-1"))
        assertNotEquals(AttentionEvents.notificationId("att-1"), AttentionEvents.notificationId("att-2"))
        // A message key's hash must not land on the attention id for the same text.
        assertNotEquals(AttentionEvents.notificationId("id:9e181886"), "id:9e181886".hashCode())
    }

    @Test
    fun theReplyRunOfAnAnnouncedOutcomeIsRememberedAndSkipped() {
        // The pure half of K1: the runId rides on the chat event envelope, and the skip constant
        // keeps the `NOTIFY_SKIP reason=attention` line exactly as the card's log contract spells it.
        val event = JSONObject(
            """{"runId":"r-9","sessionKey":"agent:main:main","seq":0,"state":"final",""" +
                """"message":{"role":"assistant","content":[{"type":"text","text":"done"}],"timestamp":1,"stopReason":"stop"}}""",
        )
        assertEquals("r-9", requireNotNull(ChatEvents.fromChatEvent(event)).runId)
        assertNull(requireNotNull(ChatEvents.fromChatEvent(JSONObject(event.toString().replace("\"runId\":\"r-9\",", "")))).runId)
        assertEquals("attention", NotificationService.SKIP_REASON_ATTENTION)
    }

    @Test
    fun theSmokeLogContractLinesAreUnchanged() {
        // K4: the lines the smoke scripts grep keep their exact names and skip-reason values.
        assertEquals(
            listOf(
                "NONE",
                "APP_IN_FOREGROUND",
                "ALREADY_SEEN",
                "DISABLED",
                "CHAT_APP_DELIVERED",
            ),
            listOf(
                NotificationService.skipReason(NotifyDecision.NOTIFY),
                NotificationService.skipReason(NotifyDecision.SKIP_APP_IN_FOREGROUND),
                NotificationService.skipReason(NotifyDecision.SKIP_ALREADY_SEEN),
                NotificationService.skipReason(NotifyDecision.SKIP_DISABLED),
                NotificationService.skipReason(NotifyDecision.SKIP_CHAT_APP_ALREADY_DELIVERED),
            ),
        )
    }
}
