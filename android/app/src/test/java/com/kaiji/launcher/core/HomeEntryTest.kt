package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The first screen's own rules: when an answer opens the Control UI itself, and its state dot. */
class HomeEntryTest {
    @Test
    fun aReadyAnswerOpensTheControlUiFromTheFirstScreen() {
        assertTrue(HomeEntry.opensDirectly(LocalState.READY))
        assertTrue(HomeEntry.opensDirectly(RemoteState.READY))
    }

    @Test
    fun anAnswerThatStillNeedsAStepLeadsIntoItsGuide() {
        assertFalse(HomeEntry.opensDirectly(LocalState.TERMUX_MISSING))
        assertFalse(HomeEntry.opensDirectly(LocalState.GATEWAY_DOWN))
        for (state in listOf(RemoteState.TAILSCALE_MISSING, RemoteState.NO_GATEWAY, RemoteState.GATEWAY_UNREACHABLE)) {
            assertFalse(state.name, HomeEntry.opensDirectly(state))
        }
    }

    @Test
    fun exactlyTheStatesWhoseGuideActionIsAnOpen() {
        // The first screen and the guide can never disagree about what "ready" means.
        for (state in LocalState.entries) {
            assertEquals(state.name, state.action == LocalAction.OPEN_KAIJIBOT, HomeEntry.opensDirectly(state))
        }
        for (state in RemoteState.entries) {
            assertEquals(state.name, state.action == RemoteAction.OPEN_GATEWAY, HomeEntry.opensDirectly(state))
        }
    }

    @Test
    fun theDotIsGreenOnlyWhenTheAnswerIsReady() {
        assertEquals(StateDot.READY, HomeEntry.localDot(LocalState.READY))
        assertEquals(StateDot.READY, HomeEntry.remoteDot(RemoteState.READY))
    }

    @Test
    fun anUnreachableGatewayWaitsAndTheRestIsNeutral() {
        assertEquals(StateDot.WAITING, HomeEntry.remoteDot(RemoteState.GATEWAY_UNREACHABLE))
        assertEquals(StateDot.NEUTRAL, HomeEntry.remoteDot(RemoteState.TAILSCALE_MISSING))
        assertEquals(StateDot.NEUTRAL, HomeEntry.remoteDot(RemoteState.NO_GATEWAY))
        assertEquals(StateDot.NEUTRAL, HomeEntry.localDot(LocalState.TERMUX_MISSING))
        assertEquals(StateDot.NEUTRAL, HomeEntry.localDot(LocalState.GATEWAY_DOWN))
    }
}
