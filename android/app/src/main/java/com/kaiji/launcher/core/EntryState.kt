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

    /**
     * Whether the screen opens "the three things to do on the computer" by itself when it renders
     * [state]: only the first time the user has no gateway to open. Nothing else moves the
     * foldouts. The unreachable state re-detects every 3 seconds, and a re-render that closed the
     * manual form would keep snapping it shut under the user's thumbs — so neither a re-detect
     * nor a change of state is a reason to take back what the user opened.
     */
    fun opensHelp(state: RemoteState, helpNeverShown: Boolean): Boolean =
        state == RemoteState.NO_GATEWAY && helpNeverShown

    /** What a saved gateway's row says under its name. */
    enum class RowNote { NONE, OPENED_LAST, UNPAIRED, UNREACHABLE }

    /**
     * A row says what the user is most likely to need to know about that gateway: one that does
     * not answer says so (a row that looks like the others reads as connected), one that was
     * never paired says where pairing happens, and otherwise the one opened last says so.
     */
    fun rowNote(paired: Boolean, reachable: Boolean, openedLast: Boolean): RowNote = when {
        !reachable -> RowNote.UNREACHABLE
        !paired -> RowNote.UNPAIRED
        openedLast -> RowNote.OPENED_LAST
        else -> RowNote.NONE
    }

    /** The saved gateways are listed whenever there are any: an unreachable one is exactly the
     *  entry the user needs to be able to remove. */
    fun listsGateways(saved: Int): Boolean = saved > 0
}

object TapBudget {
    /** R5: one tap on the first screen, then at most this many taps inside either guide. */
    const val FRESH_INSTALL_MAX_TAPS = 4
    const val RETURNING_MAX_TAPS = 2

    fun freshInstallTaps(actions: List<*>): Int = 1 + actions.size
}

/** The state dot beside a first-screen answer: ready, waiting (unreachable) or neutral. */
enum class StateDot { READY, WAITING, NEUTRAL }

/** How the first screen shows each answer. Pure: the activity renders what this decides. */
object HomeEntry {
    /**
     * A ready answer opens the Control UI from the first screen itself — one tap for a phone
     * that is already set up — while the tile still leads into its guide. Exactly the states
     * whose own guide action is an open.
     */
    fun opensDirectly(local: LocalState): Boolean = local.action == LocalAction.OPEN_KAIJIBOT

    fun opensDirectly(remote: RemoteState): Boolean = remote.action == RemoteAction.OPEN_GATEWAY

    /** 本机 is either running or waiting for the user; only 远端 can be waiting on the network. */
    fun localDot(state: LocalState): StateDot = if (state == LocalState.READY) StateDot.READY else StateDot.NEUTRAL

    fun remoteDot(state: RemoteState): StateDot = when (state) {
        RemoteState.READY -> StateDot.READY
        RemoteState.GATEWAY_UNREACHABLE -> StateDot.WAITING
        RemoteState.TAILSCALE_MISSING, RemoteState.NO_GATEWAY -> StateDot.NEUTRAL
    }
}
