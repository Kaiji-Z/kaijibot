package com.kaiji.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/** An assistant message worth showing, from a live `chat` event or a `chat.history` entry. */
data class AssistantMessage(
    val sessionKey: String,
    val id: String?,
    val text: String,
    val timestampMs: Long,
    val runId: String? = null,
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
        val message = fromMessage(payload.str("sessionKey") ?: "", payload.optJSONObject("message") ?: return null)
        // The runId rides on the event envelope (K1: a run whose outcome was already announced
        // through `attention.changed` must not notify a second time as a reply).
        return message?.copy(runId = payload.str("runId"))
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

    @Synchronized
    fun contains(key: String): Boolean = keys.containsKey(key)

    /** The remembered keys, oldest first, for persistence across process restarts. */
    @Synchronized
    fun snapshot(): List<String> = keys.keys.toList()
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

    /** A live `attention.changed` reason=added item (T6.1 K1). The inbox the user is looking at
     * already shows it, so the foreground suppresses here too. */
    fun decideAttention(item: AttentionItemView, ctx: NotifyContext): NotifyDecision {
        if (!ctx.notifyEnabled) {
            return NotifyDecision.SKIP_DISABLED
        }
        if (ctx.appInForegroundForThisGateway) {
            return NotifyDecision.SKIP_APP_IN_FOREGROUND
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

/** The catch-up after a (re)connect, session by session. Pure, so the first-connection rule is tested. */
object CatchUp {
    data class Outcome(val notified: List<AssistantMessage>, val latestMessageMs: Long?)

    /**
     * Where-and-when identity of a message. Live `chat` events carry no transcript id while
     * `chat.history` entries do, so this is the one identity both paths share.
     */
    fun eventKey(message: AssistantMessage): String = "ev:${message.sessionKey}|${message.timestampMs}"

    /** After a live message: remember its event identity, so the next catch-up recognizes its history entry. */
    fun markLive(message: AssistantMessage, seen: SeenMessages) {
        seen.add(eventKey(message))
    }

    /**
     * One `chat.history` result against the stored [baselineMs]. A baseline of 0 means this gateway
     * was never connected before: only record, nothing is replayed.
     */
    fun forSession(
        historyOldestFirst: List<AssistantMessage>,
        baselineMs: Long,
        ctx: NotifyContext,
        maxCount: Int = 5,
    ): Outcome {
        val latest = historyOldestFirst.maxOfOrNull { it.timestampMs }
        if (baselineMs <= 0L) {
            historyOldestFirst.forEach { entry ->
                ctx.seen.add(eventKey(entry))
                ctx.seen.add(entry.key)
            }
            return Outcome(emptyList(), latest)
        }
        // An entry that already arrived live (same where-and-when) must not be reported twice.
        historyOldestFirst.forEach { entry ->
            if (ctx.seen.contains(eventKey(entry))) {
                ctx.seen.add(entry.key)
            }
        }
        return Outcome(NotifyPolicy.catchUp(historyOldestFirst, baselineMs, ctx, maxCount), latest)
    }

    /** The next baseline: the gateway's "now", unless a message is stamped later. */
    fun nextBaseline(previousMs: Long, nowTs: Long?, latestMessageMs: Long?): Long =
        maxOf(previousMs, nowTs ?: 0L, latestMessageMs ?: 0L)
}

/** Per-gateway memory for the catch-up: the server-time baseline and the dedup keys. */
data class NotifyState(val baselineMs: Long = 0L, val seenKeys: List<String> = emptyList())

object NotifyStateCodec {
    fun toJson(state: NotifyState): String = JSONObject()
        .put("baselineMs", state.baselineMs)
        .put("seenKeys", JSONArray(state.seenKeys))
        .toString()

    fun fromJson(text: String?): NotifyState = try {
        val obj = JSONObject(text.orEmpty())
        NotifyState(
            baselineMs = obj.optLong("baselineMs"),
            seenKeys = obj.optJSONArray("seenKeys")?.let(GatewayFrames::strings) ?: emptyList(),
        )
    } catch (_: org.json.JSONException) {
        NotifyState()
    }

    /** Restores the dedup keys, oldest first, into a bounded set. */
    fun seenOf(state: NotifyState): SeenMessages = SeenMessages().also { seen -> state.seenKeys.forEach { seen.add(it) } }
}
