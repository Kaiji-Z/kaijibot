package com.kaiji.launcher

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity

/**
 * 常用操作: the commands a Termux install is managed with, each one tap away from Termux, plus
 * the two system settings a background gateway depends on. This class is the only source of the
 * commands — every row shows the text its own tap copies.
 */
class HelpActivity : AppCompatActivity() {

    companion object {
        private const val TERMUX_PACKAGE = "com.termux"
        private const val BOOT_COMMAND =
            "mkdir -p ~/.termux/boot && echo '. ~/.kaijibot/start-gateway.sh' > ~/.termux/boot/start-kaijibot.sh"
        private const val TERMUX_BOOT_URL = "https://f-droid.org/packages/com.termux.boot/"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_help)

        findViewById<View>(R.id.backButton).setOnClickListener {
            finish()
        }
        findViewById<TextView>(R.id.titleText).setText(R.string.help_title)

        // Each row: the command a tap copies, and the view that shows it.
        val commandRows = mapOf(
            R.id.cmdStatus to ("kaijibot gateway status" to R.id.cmdStatusCommand),
            R.id.cmdStart to (". ~/.kaijibot/start-gateway.sh" to R.id.cmdStartCommand),
            R.id.cmdRestart to ("kaijibot gateway restart" to R.id.cmdRestartCommand),
            R.id.cmdStop to ("kaijibot gateway stop" to R.id.cmdStopCommand),
            R.id.cmdLog to ("tail -50 ~/.kaijibot/gateway.log" to R.id.cmdLogCommand),
            R.id.cmdUpdate to ("kaijibot update" to R.id.cmdUpdateCommand),
            R.id.cmdOnboard to ("kaijibot onboard" to R.id.cmdOnboardCommand),
        )

        for ((rowId, row) in commandRows) {
            val (command, commandView) = row
            findViewById<TextView>(commandView).text = command
            findViewById<View>(rowId).setOnClickListener { copyAndLaunchTermux(command) }
        }

        findViewById<View>(R.id.cmdBattery).setOnClickListener {
            openBatteryOptimizationSettings()
        }

        findViewById<View>(R.id.cmdBoot).setOnClickListener {
            copyAndLaunchTermux(BOOT_COMMAND, R.string.help_boot_browser_fail)
            openUrl(TERMUX_BOOT_URL, R.string.help_browser_fail)
        }

        // Third-party notices: the two bundled installers, as shipped (name, version, license, source).
        findViewById<TextView>(R.id.termuxVersion).text = BuildConfig.TERMUX_VERSION
        findViewById<TextView>(R.id.tailscaleVersion).text = BuildConfig.TAILSCALE_VERSION
        findViewById<View>(R.id.pkgTermux).setOnClickListener { openUrl("https://github.com/termux/termux-app", R.string.help_browser_fail) }
        findViewById<View>(R.id.pkgTailscale).setOnClickListener { openUrl("https://tailscale.com", R.string.help_browser_fail) }
    }

    private fun copyAndLaunchTermux(command: String, failure: Int = R.string.help_browser_fail) {
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText("KaijiBot", command))
        Toast.makeText(this, getString(R.string.help_copied, command), Toast.LENGTH_SHORT).show()

        // Without Termux there is nothing to jump to; the command is already on the clipboard.
        val intent = packageManager.getLaunchIntentForPackage(TERMUX_PACKAGE)
        if (intent == null) {
            Toast.makeText(this, R.string.local_termux_missing, Toast.LENGTH_SHORT).show()
            return
        }
        try {
            startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {
            Toast.makeText(this, failure, Toast.LENGTH_SHORT).show()
        }
    }

    private fun openBatteryOptimizationSettings() {
        try {
            val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
        } catch (_: Exception) {
            try {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:$packageName")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
            } catch (_: Exception) {
                Toast.makeText(this, R.string.help_battery_fail, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun openUrl(url: String, failure: Int) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
        } catch (_: Exception) {
            Toast.makeText(this, failure, Toast.LENGTH_SHORT).show()
        }
    }
}
