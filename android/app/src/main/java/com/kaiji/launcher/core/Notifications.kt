package com.kaiji.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/** An assistant message worth showing, from a live `chat` event or a `chat.history` entry. */
data class AssistantMessage(
    val sessionKey: String,
    val id: String?,
    val text: String,
    val timestampMs: Long,
) {
    /** Dedup key: the transcript id when there is one, otherwise where and when it appeared. */
    val key: String = id?.let { "id:$it" } ?: "ev:$sessionKey|$timestampMs"
}

object ChatEvents {
    /**
     * The only chat-app channels this repo ships (`extensions/feishu`, `extensions/wechat`).
     * A session whose last message came from one of them already buzzed the user's phone there.
     */
    val CHAT_APP_CHANNEL_IDS: Set<String> = setOf("feishu", "wechat")

    /** Live `{type:"event", event:"chat", payload:{…}}` payload; null unless it is a final assistant text. */
    fun fromChatEvent(payload: JSONObject): AssistantMessage? {
        if (payload.str("state") != "final") {
            return null
        }
        return fromMessage(payload.str("sessionKey") ?: "", payload.optJSONObject("message") ?: return null)
    }

    /** One entry of `chat.history` → `messages[]` (carries `__kaijibot.id`). */
    fun fromHistoryMessage(sessionKey: String, message: JSONObject): AssistantMessage? =
        fromMessage(sessionKey, message)

    /** Channel of the most recent message in a session, from a `sessions.list` row; null when unknown. */
    fun lastChannelOf(row: JSONObject): String? = row.str("lastChannel")

    private fun fromMessage(sessionKey: String, message: JSONObject): AssistantMessage? {
        if (message.str("role") != "assistant") {
            return null
        }
        val text = textOf(message.optJSONArray("content")) ?: return null
        val id = message.optJSONObject("__kaijibot")?.str("id")
        return AssistantMessage(sessionKey = sessionKey, id = id, text = text, timestampMs = message.optLong("timestamp"))
    }

    private fun textOf(content: JSONArray?): String? {
        if (content == null) {
            return null
        }
        val parts = mutableListOf<String>()
        for (index in 0 until content.length()) {
            val block = content.optJSONObject(index) ?: continue
            if (block.str("type") == "text") {
                block.str("text")?.let(parts::add)
            }
        }
        return parts.joinToString("\n").trim().ifEmpty { null }
    }
}

/** Bounded set of dedup keys, shared by the live path and the catch-up path. */
class SeenMessages(private val capacity: Int = 1000) {
    private val keys = object : LinkedHashMap<String, Boolean>(128, 0.75f, false) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?): Boolean =
            size > this@SeenMessages.capacity
    }

    /** True when the key was new. */
    @Synchronized
    fun add(key: String): Boolean = keys.put(key, true) == null
}

enum class NotifyDecision {
    NOTIFY,

    /** The user is looking at this gateway's page inside the app right now. */
    SKIP_APP_IN_FOREGROUND,

    SKIP_ALREADY_SEEN,
    SKIP_DISABLED,

    /** The same message already reached the phone through Feishu / WeChat. */
    SKIP_CHAT_APP_ALREADY_DELIVERED,
}

data class NotifyContext(
    val appInForegroundForThisGateway: Boolean,
    val notifyEnabled: Boolean,
    val suppressWhenChatAppDelivers: Boolean,
    val lastChannel: String?,
    val seen: SeenMessages = SeenMessages(),
)

object NotifyPolicy {
    /** A live `chat` final event. The message is always marked seen, whatever is decided. */
    fun decideLive(message: AssistantMessage, ctx: NotifyContext): NotifyDecision {
        if (!ctx.notifyEnabled) {
            return NotifyDecision.SKIP_DISABLED
        }
        val firstTime = ctx.seen.add(message.key)
        if (ctx.appInForegroundForThisGateway) {
            return NotifyDecision.SKIP_APP_IN_FOREGROUND
        }
        if (!firstTime) {
            return NotifyDecision.SKIP_ALREADY_SEEN
        }
        if (ctx.suppressWhenChatAppDelivers && ctx.lastChannel in ChatEvents.CHAT_APP_CHANNEL_IDS) {
            return NotifyDecision.SKIP_CHAT_APP_ALREADY_DELIVERED
        }
        return NotifyDecision.NOTIFY
    }

    /**
     * [historyOldestFirst] = the `messages[]` of one `chat.history` call (the gateway returns them
     * oldest first) → the assistant messages newer than [sinceMs] that were not notified yet,
     * at most [maxCount] of the newest. Everything newer than [sinceMs] is marked seen either way.
     */
    fun catchUp(
        historyOldestFirst: List<AssistantMessage>,
        sinceMs: Long,
        ctx: NotifyContext,
        maxCount: Int = 5,
    ): List<AssistantMessage> {
        val fresh = historyOldestFirst
            .filter { it.timestampMs > sinceMs }
            .sortedBy { it.timestampMs }
        if (!ctx.notifyEnabled || ctx.appInForegroundForThisGateway) {
            fresh.forEach { ctx.seen.add(it.key) }
            return emptyList()
        }
        return fresh
            .filter { ctx.seen.add(it.key) }
            .takeLast(maxCount)
    }
}
