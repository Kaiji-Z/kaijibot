package com.kaiji.launcher.core

import org.json.JSONObject
import java.util.Base64

/**
 * Decoded `kaijibot qr` payload: `{ "url": "wss://host[:port][/path]", "bootstrapToken": "..." }`
 * (`/pair qr` adds `expiresAtMs`). The setup code is base64url(JSON) without padding.
 * The token is single-device, single-use and lives 10 minutes.
 */
data class SetupCode(
    val gatewayWsUrl: String,
    val bootstrapToken: String,
    val expiresAtMs: Long? = null,
    val pageUrl: String = wsUrlToPageUrl(gatewayWsUrl),
) {
    val isExpired: Boolean
        get() = expiresAtMs != null && System.currentTimeMillis() >= expiresAtMs
}

object SetupCodeDecoder {
    /** Null for anything that is not a well-formed KaijiBot setup code. */
    fun decode(raw: String): SetupCode? {
        val cleaned = raw.trim()
        if (cleaned.isEmpty()) {
            return null
        }
        val json = try {
            String(Base64.getUrlDecoder().decode(cleaned), Charsets.UTF_8)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return decodeJson(json)
    }

    private fun decodeJson(json: String): SetupCode? {
        val obj = try {
            JSONObject(json)
        } catch (_: org.json.JSONException) {
            return null
        }
        val url = obj.optString("url").trim()
        val token = obj.optString("bootstrapToken").trim()
        if (url.isEmpty() || token.isEmpty()) {
            return null
        }
        val expiresAtMs = if (obj.has("expiresAtMs") && !obj.isNull("expiresAtMs")) obj.optLong("expiresAtMs") else null
        return try {
            SetupCode(gatewayWsUrl = url, bootstrapToken = token, expiresAtMs = expiresAtMs)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
