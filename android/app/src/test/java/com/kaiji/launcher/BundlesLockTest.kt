package com.kaiji.launcher

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

/**
 * `android/bundles.lock.json` is the one place that says which installers the launcher ships and
 * where the build fetches them from (operator decisions of 2026-12-27: the whole Termux family
 * comes from its own official GitHub releases, never from a copy this project keeps).
 */
class BundlesLockTest {
    private val entries: List<JSONObject> by lazy {
        // Unit tests run from the module directory.
        val lockFile = File("../bundles.lock.json")
        assertTrue("no lock at ${lockFile.absolutePath}", lockFile.isFile)
        val lock = JSONArray(lockFile.readText())
        (0 until lock.length()).map { lock.getJSONObject(it) }
    }

    private fun entry(name: String): JSONObject = entries.single { it.getString("name") == name }

    @Test
    fun theTermuxFamilyIsFetchedFromItsOwnOfficialReleases() {
        val official = Regex("^https://github\\.com/termux/termux-(app|boot|api)/releases/download/[^/]+/[^/]+\\.apk$")
        for (name in listOf("termux", "termux_boot", "termux_api")) {
            val url = entry(name).getString("url")
            assertTrue("$name is not fetched from the official Termux release: $url", official.matches(url))
        }
    }

    @Test
    fun nothingIsFetchedFromACopyThisProjectKeeps() {
        for (bundled in entries) {
            val url = bundled.getString("url")
            assertFalse("an installer is fetched from this project's own release: $url", url.contains("github.com/Kaiji-Z/kaijibot/releases"))
        }
    }

    @Test
    fun everyEntryShipsAFileThatIsThereAndIsTheOneLocked() {
        val expected = listOf(
            "termux" to "com.termux",
            "tailscale" to "com.tailscale.ipn",
            "termux_boot" to "com.termux.boot",
            "termux_api" to "com.termux.api",
        )
        assertEquals(expected.map { it.first }, entries.map { it.getString("name") })
        for ((name, packageName) in expected) {
            val bundled = entry(name)
            assertEquals("$name locks another package", packageName, bundled.getString("package"))

            val file = bundled.getString("file")
            assertTrue("$name is not bundled as a raw resource: $file", file.startsWith("android/app/src/main/res/raw/"))
            val resource = file.substringAfterLast('/')
            assertTrue("$file is not a resource name", Regex("[a-z0-9_]+\\.apk").matches(resource))

            val onDisk = File("src/main/res/raw/$resource")
            assertTrue("$name is not on disk — run: bash scripts/launcher-bundles.sh fetch", onDisk.isFile)
            assertEquals("$name on disk is not the locked file", bundled.getString("sha256"), sha256Of(onDisk))
        }
    }

    @Test
    fun theProbeConstantsNameTheLockedPackages() {
        assertEquals(entry("termux").getString("package"), LocalProbe.TERMUX_PACKAGE)
        assertEquals(entry("tailscale").getString("package"), RemoteProbe.TAILSCALE_PACKAGE)
    }

    private fun sha256Of(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(1 shl 16)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) {
                    break
                }
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
