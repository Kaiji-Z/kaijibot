package com.kaiji.launcher

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Spec §2.6 #9: the log lines are the smoke scripts' contract, `scripts/launcher-smoke.sh` greps
 * each of them. T6.1 rebuilt one of them (`OPEN_DEEPLINK`, rendered and asserted in
 * `GatewayLinksTest`), so the others are pinned here by name against the sources as written: a
 * renamed or removed line fails here before it fails a chain run.
 *
 * Names only. The field formats of the lines no unit test renders are still checked by the
 * smoke itself, which is what makes them a contract in the first place.
 */
class LogContractTest {
    private val contractLines = listOf(
        // spec §2.6 #9
        "OPEN_DEEPLINK",
        "WEB_LOAD",
        "WEB_SEEDED",
        "WEB_FAIL",
        "NOTIFY",
        "NOTIFY_SKIP",
        "NATIVE_HELLO",
        "WS_DOWN",
        "CATCHUP",
        "PAIR_WAIT",
        "PAIR_OK",
        "LOCAL_STATE",
        "HOME",
        // lines the smoke greps beyond that list
        "LOCAL_ACTION",
        "REMOTE_STATE",
        "INSTALL_PROMPT",
    )

    private val sources: String by lazy {
        val root = File("src/main/java")
        assertTrue(
            "no launcher sources at ${root.absolutePath} (unit tests run from the module directory)",
            root.isDirectory,
        )
        root.walkTopDown()
            .filter { it.isFile && it.extension == "kt" }
            .joinToString("\n") { it.readText() }
    }

    @Test
    fun everyContractLineIsStillEmitted() {
        val missing = contractLines.filter { name ->
            !Regex("LauncherLog\\.(event|line|action)\\(\\s*\"$name\"").containsMatchIn(sources)
        }
        assertTrue("log contract lines no longer emitted (spec §2.6 #9): $missing", missing.isEmpty())
    }
}
