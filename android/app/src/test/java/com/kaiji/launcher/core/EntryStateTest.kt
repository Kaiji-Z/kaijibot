package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Test

class EntryStateTest {
    // ---- 本机 ----

    @Test
    fun localStateTable() {
        assertEquals(LocalState.TERMUX_MISSING, LocalEntry.state(termuxInstalled = false, gatewayReachable = false))
        assertEquals(LocalState.READY, LocalEntry.state(termuxInstalled = false, gatewayReachable = true))
        assertEquals(LocalState.GATEWAY_DOWN, LocalEntry.state(termuxInstalled = true, gatewayReachable = false))
        assertEquals(LocalState.READY, LocalEntry.state(termuxInstalled = true, gatewayReachable = true))
    }

    @Test
    fun localPrimaryActionFollowsTheState() {
        assertEquals(LocalAction.INSTALL_TERMUX, LocalState.TERMUX_MISSING.action)
        assertEquals(LocalAction.COPY_COMMAND_AND_OPEN_TERMUX, LocalState.GATEWAY_DOWN.action)
        assertEquals(LocalAction.OPEN_KAIJIBOT, LocalState.READY.action)
    }

    // ---- 远端 ----

    @Test
    fun remoteStateTable() {
        // reachability wins over every Tailscale check
        assertEquals(RemoteState.READY, RemoteEntry.state(tailscaleInstalled = false, hasSavedGateway = true, anyGatewayReachable = true))
        assertEquals(RemoteState.TAILSCALE_MISSING, RemoteEntry.state(tailscaleInstalled = false, hasSavedGateway = false, anyGatewayReachable = false))
        assertEquals(RemoteState.TAILSCALE_MISSING, RemoteEntry.state(tailscaleInstalled = false, hasSavedGateway = true, anyGatewayReachable = false))
        assertEquals(RemoteState.NO_GATEWAY, RemoteEntry.state(tailscaleInstalled = true, hasSavedGateway = false, anyGatewayReachable = false))
        assertEquals(RemoteState.GATEWAY_UNREACHABLE, RemoteEntry.state(tailscaleInstalled = true, hasSavedGateway = true, anyGatewayReachable = false))
        assertEquals(RemoteState.READY, RemoteEntry.state(tailscaleInstalled = true, hasSavedGateway = true, anyGatewayReachable = true))
    }

    @Test
    fun remotePrimaryActionFollowsTheState() {
        assertEquals(RemoteAction.INSTALL_TAILSCALE, RemoteState.TAILSCALE_MISSING.action)
        assertEquals(RemoteAction.SCAN_QR, RemoteState.NO_GATEWAY.action)
        assertEquals(RemoteAction.OPEN_TAILSCALE, RemoteState.GATEWAY_UNREACHABLE.action)
        assertEquals(RemoteAction.OPEN_GATEWAY, RemoteState.READY.action)
    }

    // ---- R5 click ceilings ----

    @Test
    fun freshInstallStaysWithinFourTaps() {
        assertEquals(4, TapBudget.freshInstallTaps(LocalEntry.FRESH_INSTALL_ACTIONS))
        assertEquals(4, TapBudget.freshInstallTaps(RemoteEntry.FRESH_INSTALL_ACTIONS))
        assert(TapBudget.freshInstallTaps(LocalEntry.FRESH_INSTALL_ACTIONS) <= TapBudget.FRESH_INSTALL_MAX_TAPS)
        assert(TapBudget.freshInstallTaps(RemoteEntry.FRESH_INSTALL_ACTIONS) <= TapBudget.FRESH_INSTALL_MAX_TAPS)
    }

    @Test
    fun returningStaysWithinTwoTaps() {
        assertEquals(2, TapBudget.freshInstallTaps(LocalEntry.RETURNING_ACTIONS))
        assertEquals(2, TapBudget.freshInstallTaps(RemoteEntry.RETURNING_ACTIONS))
        assert(TapBudget.freshInstallTaps(LocalEntry.RETURNING_ACTIONS) <= TapBudget.RETURNING_MAX_TAPS)
        assert(TapBudget.freshInstallTaps(RemoteEntry.RETURNING_ACTIONS) <= TapBudget.RETURNING_MAX_TAPS)
    }
}
