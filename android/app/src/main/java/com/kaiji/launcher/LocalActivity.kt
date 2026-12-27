package com.kaiji.launcher

import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.kaiji.launcher.core.GatewayLinks
import com.kaiji.launcher.core.HomeEntry
import com.kaiji.launcher.core.LocalAction
import com.kaiji.launcher.core.LocalEntry
import com.kaiji.launcher.core.LocalState
import java.util.Locale
import java.util.concurrent.Executors

/**
 * 本机：KaijiBot runs in Termux on this phone. One status line, one sentence, one primary button.
 * The next step is decided by what is detected; the user never has to know which step they are on.
 */
class LocalActivity : AppCompatActivity() {

    companion object {
        /** Debug builds only: point the on-phone gateway at another page URL (the isolated smoke gateway). */
        const val EXTRA_LOCAL_URL = "localUrl"

        /** Debug builds only: skip the Termux check and treat the gateway as running. */
        const val EXTRA_SKIP_CHECKS = "skipLocalChecks"
        const val TERMUX_PACKAGE = LocalProbe.TERMUX_PACKAGE
        const val INSTALL_CMD = "curl -fsSL https://gitee.com/kaiji1126/kaijibot/raw/main/scripts/install-termux.sh | bash"
        private const val STATE_BOOT_SKIPPED = "bootSkipped"
    }

    private lateinit var statusDot: View
    private lateinit var statusText: TextView
    private lateinit var descText: TextView
    private lateinit var commandBlock: View
    private lateinit var hintText: TextView
    private lateinit var actionButton: Button
    private lateinit var skipButton: View
    private val detector = Executors.newSingleThreadExecutor()
    private var generation = 0
    private var pageUrl = GatewayLinks.LOCAL_PAGE_URL
    private var skipChecks = false
    private var bootSkipped = false
    private var state: LocalState = LocalState.TERMUX_MISSING

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (DebugBuild.allowed(this)) {
            skipChecks = intent.getBooleanExtra(EXTRA_SKIP_CHECKS, false)
            LocalProbe.debugPageUrl(intent.getStringExtra(EXTRA_LOCAL_URL))?.let { pageUrl = it }
        }
        bootSkipped = savedInstanceState?.getBoolean(STATE_BOOT_SKIPPED) ?: false
        setContentView(R.layout.activity_local)
        statusDot = findViewById(R.id.statusDot)
        statusText = findViewById(R.id.statusText)
        descText = findViewById(R.id.descText)
        commandBlock = findViewById(R.id.commandBlock)
        hintText = findViewById(R.id.hintText)
        actionButton = findViewById(R.id.actionButton)
        skipButton = findViewById(R.id.skipButton)
        findViewById<TextView>(R.id.titleText).setText(R.string.local_title)
        findViewById<TextView>(R.id.commandText).text = INSTALL_CMD
        findViewById<View>(R.id.backButton).setOnClickListener { finish() }
        actionButton.setOnClickListener { perform(state.action) }
        skipButton.setOnClickListener {
            LauncherLog.action("LOCAL_ACTION", "SKIP_${LocalAction.INSTALL_TERMUX_BOOT.name}")
            bootSkipped = true
            detect()
        }
    }

    override fun onResume() {
        super.onResume()
        detect()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean(STATE_BOOT_SKIPPED, bootSkipped)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        detector.shutdownNow()
        super.onDestroy()
    }

    private fun detect() {
        val gen = ++generation
        val skip = skipChecks
        val url = pageUrl
        val bootSkipped = bootSkipped
        detector.execute {
            // Reachability is the only signal that KaijiBot is installed, and it wins over the Termux check.
            val next = if (skip) {
                LocalState.READY
            } else {
                LocalEntry.state(
                    termuxInstalled = LocalProbe.isTermuxInstalled(packageManager),
                    termuxBootInstalled = LocalProbe.isTermuxBootInstalled(packageManager),
                    gatewayReachable = LocalProbe.isGatewayReachable(url),
                    bootSkipped = bootSkipped,
                )
            }
            runOnUiThread {
                if (gen == generation && !isFinishing) {
                    render(next)
                }
            }
        }
    }

    private fun render(next: LocalState) {
        state = next
        statusDot.showStateDot(HomeEntry.localDot(next))
        LauncherLog.event("LOCAL_STATE", "state" to next.name.lowercase(Locale.ROOT), "url" to GatewayLinks.logSafe(pageUrl))
        commandBlock.visibility = if (next == LocalState.GATEWAY_DOWN) View.VISIBLE else View.GONE
        hintText.visibility = if (next == LocalState.GATEWAY_DOWN) View.VISIBLE else View.GONE
        skipButton.visibility = if (next == LocalEntry.skippable) View.VISIBLE else View.GONE
        when (next) {
            LocalState.TERMUX_MISSING -> {
                statusText.text = getString(R.string.local_status_termux_missing)
                descText.text = getString(R.string.local_desc_termux_missing)
                actionButton.setText(R.string.local_action_install_termux)
            }

            LocalState.TERMUX_BOOT_MISSING -> {
                statusText.text = getString(R.string.local_status_termux_boot_missing)
                descText.text = getString(R.string.local_desc_termux_boot_missing)
                actionButton.setText(R.string.local_action_install_termux_boot)
            }

            LocalState.GATEWAY_DOWN -> {
                statusText.text = getString(R.string.local_status_gateway_down)
                descText.text = getString(R.string.local_desc_gateway_down)
                actionButton.setText(R.string.local_action_copy_and_open)
            }

            LocalState.READY -> {
                statusText.text = getString(R.string.local_status_ready)
                descText.text = getString(R.string.local_desc_ready)
                actionButton.setText(R.string.local_action_open)
            }
        }
    }

    private fun perform(action: LocalAction) {
        LauncherLog.action("LOCAL_ACTION", action.name)
        when (action) {
            LocalAction.INSTALL_TERMUX ->
                BundledApkInstaller.install(this, R.raw.termux, "termux.apk", TERMUX_PACKAGE)

            LocalAction.INSTALL_TERMUX_BOOT ->
                BundledApkInstaller.install(this, R.raw.termux_boot, "termux-boot.apk", LocalProbe.TERMUX_BOOT_PACKAGE)

            LocalAction.COPY_COMMAND_AND_OPEN_TERMUX -> {
                copyToClipboard("KaijiBot", INSTALL_CMD, getString(R.string.local_command_copied))
                if (!openApp(TERMUX_PACKAGE)) {
                    android.widget.Toast.makeText(this, R.string.local_termux_missing, android.widget.Toast.LENGTH_SHORT).show()
                }
            }

            LocalAction.OPEN_KAIJIBOT -> GatewayActivity.open(
                this,
                GatewayLinks.LOCAL_PROFILE_ID,
                localPageUrl = if (DebugBuild.allowed(this)) pageUrl.takeIf { it != GatewayLinks.LOCAL_PAGE_URL } else null,
            )
        }
    }
}
