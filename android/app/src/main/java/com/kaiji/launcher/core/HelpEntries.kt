package com.kaiji.launcher.core

/** What a tap on the 开机自启动 row of 常用操作 does, decided by whether Termux:Boot is installed. */
enum class BootRow {
    /** Termux:Boot is missing: the bundled one is handed to the system installer. */
    INSTALL_PLUGIN,

    /** Termux:Boot is installed: the start script is copied and Termux opens to paste it into. */
    COPY_START_COMMAND,
}

/**
 * How the rows of 常用操作 that concern Termux's plugins behave. Pure: the activity renders what
 * this decides.
 */
object HelpEntries {
    fun bootRow(termuxBootInstalled: Boolean): BootRow =
        if (termuxBootInstalled) BootRow.COPY_START_COMMAND else BootRow.INSTALL_PLUGIN

    /**
     * Termux:API is installed from the help page alone — it is not a step of the guide (operator
     * decision of 2026-12-27) — and a tap has something to install only while it is missing.
     */
    fun apiRowInstalls(termuxApiInstalled: Boolean): Boolean = !termuxApiInstalled
}
