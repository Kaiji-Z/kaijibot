package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EntryStateTest {
    // ---- the 远端 foldouts ----

    @Test
    fun theThreeStepsOpenByThemselvesOnceAndOnlyWhenThereIsNoGateway() {
        assertTrue(RemoteEntry.opensHelp(RemoteState.NO_GATEWAY, helpNeverShown = true))
        for (state in RemoteState.entries) {
            assertFalse(state.name, RemoteEntry.opensHelp(state, helpNeverShown = false))
        }
        assertFalse(RemoteEntry.opensHelp(RemoteState.TAILSCALE_MISSING, helpNeverShown = true))
        assertFalse(RemoteEntry.opensHelp(RemoteState.GATEWAY_UNREACHABLE, helpNeverShown = true))
        assertFalse(RemoteEntry.opensHelp(RemoteState.READY, helpNeverShown = true))
    }

    // ---- the saved gateways ----

    @Test
    fun aGatewayThatDoesNotAnswerSaysSo() {
        assertEquals(RemoteEntry.RowNote.UNREACHABLE, RemoteEntry.rowNote(paired = true, reachable = false, openedLast = true))
        assertEquals(RemoteEntry.RowNote.UNREACHABLE, RemoteEntry.rowNote(paired = false, reachable = false, openedLast = false))
        assertEquals(RemoteEntry.RowNote.UNPAIRED, RemoteEntry.rowNote(paired = false, reachable = true, openedLast = false))
        assertEquals(RemoteEntry.RowNote.OPENED_LAST, RemoteEntry.rowNote(paired = true, reachable = true, openedLast = true))
        assertEquals(RemoteEntry.RowNote.NONE, RemoteEntry.rowNote(paired = true, reachable = true, openedLast = false))
    }

    @Test
    fun savedGatewaysAreListedWhetherOrNotOneAnswers() {
        assertFalse(RemoteEntry.listsGateways(0))
        assertTrue(RemoteEntry.listsGateways(1))
    }

    // ---- 本机 ----

    @Test
    fun localStateTable() {
        assertEquals(LocalState.TERMUX_MISSING, LocalEntry.state(termuxInstalled = false, termuxBootInstalled = false, gatewayReachable = false))
        assertEquals(LocalState.READY, LocalEntry.state(termuxInstalled = false, termuxBootInstalled = false, gatewayReachable = true))
        // Termux without its boot plugin: the bundled Termux:Boot comes before the install command
        // (operator decision of 2026-12-27: it is a step of the guide, with its own tap).
        assertEquals(LocalState.TERMUX_BOOT_MISSING, LocalEntry.state(termuxInstalled = true, termuxBootInstalled = false, gatewayReachable = false))
        assertEquals(LocalState.GATEWAY_DOWN, LocalEntry.state(termuxInstalled = true, termuxBootInstalled = true, gatewayReachable = false))
        assertEquals(LocalState.READY, LocalEntry.state(termuxInstalled = true, termuxBootInstalled = true, gatewayReachable = true))
        // a running gateway needs nothing more, whatever plugins it lacks
        assertEquals(LocalState.READY, LocalEntry.state(termuxInstalled = true, termuxBootInstalled = false, gatewayReachable = true))
    }

    @Test
    fun skippingTheBootPluginLeadsOnToTheInstallCommand() {
        // A Termux signed by another source (F-Droid's) refuses the bundled Termux:Boot; the guide
        // must still reach the install command.
        assertEquals(
            LocalState.GATEWAY_DOWN,
            LocalEntry.state(termuxInstalled = true, termuxBootInstalled = false, gatewayReachable = false, bootSkipped = true),
        )
        // A skip stands in for Termux:Boot alone.
        assertEquals(LocalState.TERMUX_MISSING, LocalEntry.state(termuxInstalled = false, termuxBootInstalled = false, gatewayReachable = false, bootSkipped = true))
        assertEquals(LocalState.TERMUX_BOOT_MISSING, LocalEntry.state(termuxInstalled = true, termuxBootInstalled = false, gatewayReachable = false, bootSkipped = false))
    }

    @Test
    fun localPrimaryActionFollowsTheState() {
        assertEquals(LocalAction.INSTALL_TERMUX, LocalState.TERMUX_MISSING.action)
        assertEquals(LocalAction.INSTALL_TERMUX_BOOT, LocalState.TERMUX_BOOT_MISSING.action)
        assertEquals(LocalAction.COPY_COMMAND_AND_OPEN_TERMUX, LocalState.GATEWAY_DOWN.action)
        assertEquals(LocalAction.OPEN_KAIJIBOT, LocalState.READY.action)
    }

    @Test
    fun onlyTheBootStepCanBeSkipped() {
        assertEquals(LocalState.TERMUX_BOOT_MISSING, LocalEntry.skippable)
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
    fun freshInstallStaysWithinFiveTaps() {
        // One tap on the first screen, then Termux, Termux:Boot, the install command and the open
        // (the Termux:Boot tap was added by operator decision of 2026-12-27; the ceiling rose
        // from 4 with it).
        assertEquals(
            listOf(
                LocalAction.INSTALL_TERMUX,
                LocalAction.INSTALL_TERMUX_BOOT,
                LocalAction.COPY_COMMAND_AND_OPEN_TERMUX,
                LocalAction.OPEN_KAIJIBOT,
            ),
            LocalEntry.FRESH_INSTALL_ACTIONS,
        )
        assertEquals(5, TapBudget.freshInstallTaps(LocalEntry.FRESH_INSTALL_ACTIONS))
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
