package com.kaiji.launcher.core

/**
 * Pure state machines behind the first screen ("Where is KaijiBot installed?": on this phone
 * or on a remote computer) and the two guides. Activities turn sensor results into the
 * booleans, then render the state.
 */
enum class LocalAction { INSTALL_TERMUX, COPY_COMMAND_AND_OPEN_TERMUX, OPEN_KAIJIBOT }

enum class LocalState(val action: LocalAction) {
    /** Termux is not installed: offer the bundled Termux APK. */
    TERMUX_MISSING(LocalAction.INSTALL_TERMUX),

    /** Termux is installed but nothing listens on the gateway port: copy the install command. */
    GATEWAY_DOWN(LocalAction.COPY_COMMAND_AND_OPEN_TERMUX),

    /** The on-phone gateway answers on its port: open the Control UI in the app. */
    READY(LocalAction.OPEN_KAIJIBOT),
}

object LocalEntry {
    /** Reachability wins: it is the only signal that KaijiBot is installed. */
    fun state(termuxInstalled: Boolean, gatewayReachable: Boolean): LocalState = when {
        gatewayReachable -> LocalState.READY
        !termuxInstalled -> LocalState.TERMUX_MISSING
        else -> LocalState.GATEWAY_DOWN
    }

    /** Fresh phone → first Control UI. One primary tap per state; the last one opens the UI. */
    val FRESH_INSTALL_ACTIONS: List<LocalAction> = listOf(
        LocalAction.INSTALL_TERMUX,
        LocalAction.COPY_COMMAND_AND_OPEN_TERMUX,
        LocalAction.OPEN_KAIJIBOT,
    )

    /** Returning: the first-screen tap plus this one. */
    val RETURNING_ACTIONS: List<LocalAction> = listOf(LocalAction.OPEN_KAIJIBOT)
}

enum class RemoteAction { INSTALL_TAILSCALE, OPEN_TAILSCALE, SCAN_QR, OPEN_GATEWAY }

enum class RemoteState(val action: RemoteAction) {
    /** No saved gateway answers and Tailscale is not installed. */
    TAILSCALE_MISSING(RemoteAction.INSTALL_TAILSCALE),

    /** Tailscale is installed, but no gateway is saved yet: scan the QR from the remote computer. */
    NO_GATEWAY(RemoteAction.SCAN_QR),

    /** Gateways are saved but none answers: Tailscale is off or not logged in. */
    GATEWAY_UNREACHABLE(RemoteAction.OPEN_TAILSCALE),

    /** At least one saved gateway answers: open the most recently used one. */
    READY(RemoteAction.OPEN_GATEWAY),
}

object RemoteEntry {
    /** [reachable] = ids of saved gateways whose `/api/status` answered. Reachability wins over Tailscale checks. */
    fun state(
        tailscaleInstalled: Boolean,
        hasSavedGateway: Boolean,
        anyGatewayReachable: Boolean,
    ): RemoteState = when {
        anyGatewayReachable -> RemoteState.READY
        !tailscaleInstalled -> RemoteState.TAILSCALE_MISSING
        hasSavedGateway -> RemoteState.GATEWAY_UNREACHABLE
        else -> RemoteState.NO_GATEWAY
    }

    /**
     * Worst case on a fresh phone: install Tailscale, open it to log in, scan.
     * After the remote approval the app opens the Control UI by itself (no tap).
     */
    val FRESH_INSTALL_ACTIONS: List<RemoteAction> = listOf(
        RemoteAction.INSTALL_TAILSCALE,
        RemoteAction.OPEN_TAILSCALE,
        RemoteAction.SCAN_QR,
    )

    val RETURNING_ACTIONS: List<RemoteAction> = listOf(RemoteAction.OPEN_GATEWAY)
}

object TapBudget {
    /** R5: one tap on the first screen, then at most this many taps inside either guide. */
    const val FRESH_INSTALL_MAX_TAPS = 4
    const val RETURNING_MAX_TAPS = 2

    fun freshInstallTaps(actions: List<*>): Int = 1 + actions.size
}
