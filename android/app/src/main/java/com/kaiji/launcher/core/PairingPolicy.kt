package com.kaiji.launcher.core

/** Timeout and retry rules of the pairing screen. Pure, so they are unit-tested. */
object PairingPolicy {
    /** `kaijibot qr` tokens live 10 minutes; the app gives up at the same point. */
    const val QR_TTL_MS = 10 * 60 * 1000L
    const val RETRY_DELAY_MS = 3_000L

    /** The cut-off for one pairing attempt: the QR's own expiry when it carries one, else scan time + TTL. */
    fun deadlineMs(startedAtMs: Long, expiresAtMs: Long?): Long =
        expiresAtMs?.takeIf { it > 0L } ?: (startedAtMs + QR_TTL_MS)

    fun isExpired(startedAtMs: Long, nowMs: Long, expiresAtMs: Long?): Boolean =
        nowMs >= deadlineMs(startedAtMs, expiresAtMs)

    /** `kaijibot devices approve <requestId>`, or a placeholder while the id is unknown. */
    fun approvalCommand(requestId: String?): String =
        "kaijibot devices approve ${requestId?.takeIf { it.isNotBlank() } ?: "<requestId>"}"
}
