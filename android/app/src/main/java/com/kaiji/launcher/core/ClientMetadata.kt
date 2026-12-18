package com.kaiji.launcher.core

import org.json.JSONTokener

/**
 * The client metadata (platform, device family) a native connection claims.
 *
 * The gateway pins both on a paired device at approval time and asks for a new approval when a
 * later connection with the same identity claims anything else (`metadata-upgrade` in
 * `src/gateway/server/ws-connection/message-handler.ts`). The Control UI page claims
 * `navigator.platform` and no device family, and it shares this app's identity, so every native
 * connection has to claim exactly that.
 */
object ClientMetadata {
    /** No device family: the connect frame then omits the field (its schema rejects empty strings). */
    const val NO_DEVICE_FAMILY = ""

    /** What to claim before the WebView was ever read, or when it cannot be read. */
    const val FALLBACK_PLATFORM = DeviceAuth.PLATFORM

    /** `WebView.evaluateJavascript("navigator.platform")` hands back a JSON string literal. */
    fun decodeWebViewPlatform(raw: String?): String? = try {
        (JSONTokener(raw.orEmpty()).nextValue() as? String)?.trim()?.ifEmpty { null }
    } catch (_: Exception) {
        null
    }
}
