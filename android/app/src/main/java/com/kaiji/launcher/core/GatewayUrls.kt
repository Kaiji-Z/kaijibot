package com.kaiji.launcher.core

import java.util.Locale

// gateway ws url ↔ Control UI page url. Both live on the same authority.
private val GATEWAY_URL_PATTERN = Regex("^(wss|ws|https|http)://([^/?#]+)([^?#]*)$", RegexOption.IGNORE_CASE)

/** `wss://box.ts.net` → `https://box.ts.net/`; `ws://127.0.0.1:18799` → `http://127.0.0.1:18799/`. */
fun wsUrlToPageUrl(wsUrl: String): String = convertGatewayUrl(wsUrl, "wss" to "https", "ws" to "http", trailingSlash = true)

/** Inverse of [wsUrlToPageUrl]: `https://box.ts.net/` → `wss://box.ts.net`. */
fun pageUrlToWsUrl(pageUrl: String): String = convertGatewayUrl(pageUrl, "https" to "wss", "http" to "ws", trailingSlash = false)

private fun convertGatewayUrl(raw: String, vararg schemes: Pair<String, String>, trailingSlash: Boolean): String {
    val match = GATEWAY_URL_PATTERN.matchEntire(raw.trim())
        ?: throw IllegalArgumentException("not a gateway URL: $raw")
    val scheme = match.groupValues[1].lowercase(Locale.ROOT)
    val mapped = schemes.firstOrNull { it.first == scheme }?.second
        ?: throw IllegalArgumentException("unsupported scheme in gateway URL: $raw")
    val authority = match.groupValues[2]
    if (authority.isBlank()) {
        throw IllegalArgumentException("missing host in gateway URL: $raw")
    }
    val path = match.groupValues[3].trimEnd('/')
    return "$mapped://$authority$path${if (trailingSlash) "/" else ""}"
}

/** `wss://box.ts.net/` → `box.ts.net`. */
fun hostOf(url: String): String = GATEWAY_URL_PATTERN.matchEntire(url.trim())?.groupValues?.get(2) ?: url.trim()
