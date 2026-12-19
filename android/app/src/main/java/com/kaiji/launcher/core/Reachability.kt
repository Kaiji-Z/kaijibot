package com.kaiji.launcher.core

/** What the gateway's `GET <pageUrl>/api/status` has to say for that gateway to count as reachable. */
object Reachability {
    /**
     * Any answer from 200 to 499 means the gateway is there. A remote peer is asked for
     * credentials on that path (loopback bypasses token auth), and a 401 still means the network
     * path works and Tailscale is up. A 5xx means the gateway itself is not serving.
     */
    fun statusCountsAsReachable(responseCode: Int): Boolean = responseCode in 200..499
}
