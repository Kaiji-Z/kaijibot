package com.kaiji.launcher.core

import java.net.URI
import java.net.URLEncoder
import java.util.Locale

/**
 * URLs for the WebView shell. Pure, so the token rules are unit-tested: a device token
 * only ever travels in the URL fragment, never in a query string.
 */
object GatewayLinks {
    /** The on-phone gateway is a pseudo-profile: not paired, the page makes its own identity. */
    const val LOCAL_PROFILE_ID = "local"
    const val LOCAL_PAGE_URL = "http://127.0.0.1:18789/"
    const val SEED_PATH_SUFFIX = "__launcher_seed__"
    const val IDENTITY_STORAGE_KEY = "kaijibot-device-identity-v1"

    fun localProfile(pageUrl: String = LOCAL_PAGE_URL): GatewayProfile = GatewayProfile(
        id = LOCAL_PROFILE_ID,
        wsUrl = pageUrlToWsUrl(pageUrl),
        deviceToken = "",
        scopes = emptyList(),
        pairedAtMs = 0L,
        lastOpenedAtMs = 0L,
    )

    /**
     * Remote and paired: `<pageUrl>#token=<deviceToken>`, plus `&session=<key>` when a notification
     * should land in a conversation, plus `&attention=<id>` when it should land on a "needs you"
     * item (T6.1 K2). Without a token (on-phone, or paired by the page itself): `<pageUrl>#session=<key>`.
     */
    fun pageFor(profile: GatewayProfile, sessionKey: String? = null, attentionId: String? = null): String {
        val fragments = mutableListOf<String>()
        if (profile.isPaired) {
            fragments += "token=${profile.deviceToken}"
        }
        if (sessionKey != null) {
            fragments += "session=${encode(sessionKey)}"
        }
        if (attentionId != null) {
            fragments += "attention=${encode(attentionId)}"
        }
        return if (fragments.isEmpty()) profile.pageUrl else profile.pageUrl + "#" + fragments.joinToString("&")
    }

    /** Form encoding for one query-style value inside the fragment (`agent:main` → `agent%3Amain`). */
    fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

    /** `https://box.ts.net/` → `https://box.ts.net`; the page URL itself when it does not parse. */
    fun originOf(pageUrl: String): String = try {
        val uri = URI(pageUrl.trim())
        "${uri.scheme}://${uri.rawAuthority}"
    } catch (_: Exception) {
        pageUrl
    }

    /** The URL without its fragment — what goes into a log line. */
    fun logSafe(url: String): String = url.substringBefore('#')

    /**
     * The `OPEN_DEEPLINK …` log line's fields, in order (§2.6 #9: the smoke scripts grep the line,
     * K4 keeps the existing format — `attention=` may only be appended at the end). Null when
     * there is nothing to link about, in which case no line is logged.
     */
    fun deeplinkLogFields(profileId: String, sessionKey: String?, attentionId: String?): Array<Pair<String, Any?>>? {
        if (sessionKey == null && attentionId == null) {
            return null
        }
        val fields = mutableListOf<Pair<String, Any?>>("profile" to profileId)
        if (sessionKey != null) {
            fields += "session" to sessionKey
        }
        if (attentionId != null) {
            fields += "attention" to attentionId
        }
        return fields.toTypedArray()
    }

    /** The page override a notification deep link must carry for the on-phone gateway: the
     * service knows the real local page (a debug or smoke run serves it off the default
     * port), and the default 127.0.0.1:18789 is only a guess. Remote profiles carry their
     * own page URL and need no extra. */
    fun notificationLocalPageUrl(profileId: String, pageUrl: String?): String? =
        if (profileId == LOCAL_PROFILE_ID) pageUrl else null

    /** A blank page on the gateway's own origin, so its localStorage is the Control UI's. */
    fun seedUrl(pageUrl: String): String = pageUrl + SEED_PATH_SUFFIX

    /**
     * Whether a finished document is where the seed navigation landed. Normally that is the blank
     * page itself. Once the Control UI's service worker controls the origin it answers that
     * navigation itself and the app boots under the seed path, its router rewriting the address
     * before the page finishes loading — anything under the seed path still counts. The real
     * page's own address never does.
     */
    fun isSeedDocument(pageUrl: String, documentUrl: String): Boolean {
        val document = documentUrl.substringBefore('#')
        val seed = seedUrl(pageUrl)
        return document == seed || document.startsWith("$seed/") || document.startsWith("$seed?")
    }
}

/** The advanced "enter the address by hand" foldout. */
object ManualEntry {
    /** Accepts `wss://host[:port][/path]` or `https://host[:port][/path]`; returns the gateway WebSocket URL. */
    fun normalizeWsUrl(raw: String): String? {
        val input = raw.trim()
        val scheme = input.substringBefore("://").lowercase(Locale.ROOT)
        if (scheme != "wss" && scheme != "https") {
            return null
        }
        if (input.any { it == '@' || it == '?' || it == '#' || it.isWhitespace() }) {
            return null
        }
        // `https://` is the page's address; the gateway WebSocket sits beside it.
        val wsInput = if (scheme == "https") "wss://" + input.substringAfter("://") else input
        return try {
            pageUrlToWsUrl(wsUrlToPageUrl(wsInput)).takeIf { wsUrl -> hostOf(wsUrl).isNotBlank() }
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
