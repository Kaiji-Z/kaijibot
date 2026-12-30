package com.kaiji.launcher.core

import org.json.JSONObject

/**
 * T6.1 (K1–K4): the gateway's attention-registry events, parsed. Pure, so the decision table
 * and the notification ids are unit-tested. An `attention.changed` payload looks like
 * `{item:{id, kind, status, agentId?, createdAtMs, updatedAtMs, detail:{kind, runId?, …}}, reason}`
 * with reasons added / updated / acknowledged / resolved / removed.
 */
object AttentionEvents {
    /** The capability probe (K1): the hello's `features.methods` carries `attention.list`. */
    fun gatewayNotifiesAttention(helloMethods: List<String>): Boolean = "attention.list" in helloMethods

    /** A stable notification id per item, prefixed so it never collides with message ids. */
    fun notificationId(itemId: String): Int = "attention:$itemId".hashCode()

    /** The seen-set key, so a re-broadcast of the same item does not re-notify. */
    fun seenKey(itemId: String): String = "attention:$itemId"

    /** The runId of a done / handoff / error item; reply notifications for that run are skipped. */
    fun runIdOf(payload: JSONObject): String? =
        payload.optJSONObject("item")?.optJSONObject("detail")?.str("runId")

    /** K3: the item whose notification must be withdrawn (acknowledged / resolved / removed). */
    fun withdrawnItemId(payload: JSONObject): String? {
        when (payload.str("reason")) {
            "acknowledged", "resolved", "removed" -> Unit
            else -> return null
        }
        return payload.optJSONObject("item")?.str("id")?.takeIf { it.isNotEmpty() }
    }

    /** K1: the item to notify about — reason=added, status=open, one of the notify-worthy kinds. */
    fun addedItem(payload: JSONObject): AttentionItemView? {
        if (payload.str("reason") != "added") {
            return null
        }
        val item = payload.optJSONObject("item") ?: return null
        val id = item.str("id")?.takeIf { it.isNotEmpty() } ?: return null
        val kind = item.str("kind") ?: return null
        if (kind !in NOTIFY_KINDS) {
            return null
        }
        if (item.str("status") != "open") {
            return null
        }
        val detail = item.optJSONObject("detail") ?: JSONObject()
        return AttentionItemView(
            id = id,
            kind = kind,
            text = itemText(detail, kind),
            runId = detail.str("runId"),
        )
    }

    /** One line of human text for the notification, from the detail union's own fields. */
    fun itemText(detail: JSONObject, kind: String): String {
        val preferred = when (kind) {
            "question" -> detail.str("question")
            "approval.exec" -> detail.str("command")
            "approval.plugin" -> detail.str("packageName") ?: detail.str("pluginId")
            "run.error" -> detail.str("errorMessage")
            "run.done" -> detail.str("preview")
            // The handoff result carries no preview (schema: additionalProperties false); the
            // agent the task went to is the one informative field.
            "handoff.done" -> detail.str("toAgentId")
            "pairing" -> detail.str("displayName") ?: detail.str("platform")
            else -> null
        }
        return preferred?.trim()?.takeUnless { it.isEmpty() } ?: "需要你处理"
    }

    /** §4.5's two tiers: 必须处理 (approvals / pairing / question) and 提醒 (run outcomes). */
    val NOTIFY_KINDS: Set<String> = setOf(
        "approval.exec",
        "approval.plugin",
        "pairing",
        "question",
        "run.error",
        "run.done",
        "handoff.done",
    )

    /**
     * N5 (.goal/SPEC-needs-you-activity.md §3): what a locked screen may show about an attention
     * item — the bot and that it needs the user, whatever the kind; never the command, the
     * question or the error text. The notification itself keeps its text (unlocked, the shade
     * reads as before); this is the public version Android puts on a locked screen in its place.
     */
    fun lockScreenVersion(item: AttentionItemView): LockScreenText = LockScreenText(
        title = "KaijiBot",
        text = "需要你",
    )
}

/** The two lines of a notification's lock-screen version. */
data class LockScreenText(
    val title: String,
    val text: String,
)

/** The parsed item the notification path needs. */
data class AttentionItemView(
    val id: String,
    val kind: String,
    val text: String,
    val runId: String?,
)
