package com.kaiji.launcher.core

import com.kaiji.launcher.LocalProbe
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 常用操作 (the help page) is where Termux:API is installed from — it is not a step of the guide
 * (operator decision of 2026-12-27) — and where 开机自启动 changes with what is installed.
 */
class HelpEntriesTest {
    @Test
    fun theBootRowInstallsTheBundledPluginUntilThereIsOneToStartTheGateway() {
        assertEquals(BootRow.INSTALL_PLUGIN, HelpEntries.bootRow(termuxBootInstalled = false))
        assertEquals(BootRow.COPY_START_COMMAND, HelpEntries.bootRow(termuxBootInstalled = true))
    }

    @Test
    fun theApiRowInstallsOnlyWhileTermuxApiIsMissing() {
        assertTrue(HelpEntries.apiRowInstalls(termuxApiInstalled = false))
        assertFalse(HelpEntries.apiRowInstalls(termuxApiInstalled = true))
    }

    @Test
    fun theBundledPluginsAreTheOnesTheLockNames() {
        assertEquals("com.termux.boot", LocalProbe.TERMUX_BOOT_PACKAGE)
        assertEquals("com.termux.api", LocalProbe.TERMUX_API_PACKAGE)
    }
}
