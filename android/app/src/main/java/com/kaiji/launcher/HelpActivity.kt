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
import com.kaiji.launcher.core.BootRow
import com.kaiji.launcher.core.HelpEntries

/**
 * 常用操作: the commands a Termux install is managed with, each one tap away from Termux, plus
 * the system settings and Termux's plugins a background gateway depends on. This class is the
 * only source of the commands — every row shows the text its own tap copies.
 */
class HelpActivity : AppCompatActivity() {

    companion object {
        private const val TERMUX_PACKAGE = LocalProbe.TERMUX_PACKAGE
        private const val BOOT_COMMAND =
            "mkdir -p ~/.termux/boot && echo '. ~/.kaijibot/start-gateway.sh' > ~/.termux/boot/start-kaijibot.sh"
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

        // The plugin rows act by what is installed (HelpEntries decides).
        findViewById<View>(R.id.cmdBoot).setOnClickListener {
            when (HelpEntries.bootRow(LocalProbe.isTermuxBootInstalled(packageManager))) {
                BootRow.INSTALL_PLUGIN ->
                    BundledApkInstaller.install(this, R.raw.termux_boot, "termux-boot.apk", LocalProbe.TERMUX_BOOT_PACKAGE)

                BootRow.COPY_START_COMMAND ->
                    copyAndLaunchTermux(BOOT_COMMAND, R.string.help_browser_fail)
            }
        }
        findViewById<View>(R.id.cmdApi).setOnClickListener {
            if (HelpEntries.apiRowInstalls(LocalProbe.isTermuxApiInstalled(packageManager))) {
                BundledApkInstaller.install(this, R.raw.termux_api, "termux-api.apk", LocalProbe.TERMUX_API_PACKAGE)
            } else {
                Toast.makeText(this, getString(R.string.help_api_installed, BuildConfig.TERMUX_API_VERSION), Toast.LENGTH_SHORT).show()
            }
        }

        // Third-party notices: the bundled installers, as shipped (name, version, license, source).
        findViewById<TextView>(R.id.termuxVersion).text = BuildConfig.TERMUX_VERSION
        findViewById<TextView>(R.id.termuxBootVersion).text = BuildConfig.TERMUX_BOOT_VERSION
        findViewById<TextView>(R.id.tailscaleVersion).text = BuildConfig.TAILSCALE_VERSION
        findViewById<TextView>(R.id.termuxApiVersion).text = BuildConfig.TERMUX_API_VERSION
        findViewById<View>(R.id.pkgTermux).setOnClickListener { openUrl("https://github.com/termux/termux-app", R.string.help_browser_fail) }
        findViewById<View>(R.id.pkgTermuxBoot).setOnClickListener { openUrl("https://github.com/termux/termux-boot", R.string.help_browser_fail) }
        findViewById<View>(R.id.pkgTailscale).setOnClickListener { openUrl("https://tailscale.com", R.string.help_browser_fail) }
        findViewById<View>(R.id.pkgTermuxApi).setOnClickListener { openUrl("https://github.com/termux/termux-api", R.string.help_browser_fail) }
    }

    override fun onResume() {
        super.onResume()
        // Back from the system installer, a plugin may have been installed meanwhile.
        renderPluginRows()
    }

    /** 开机自启动 and Termux:API: the note that says what a tap does. */
    private fun renderPluginRows() {
        val bootNote = findViewById<TextView>(R.id.cmdBootNote)
        val apiNote = findViewById<TextView>(R.id.cmdApiNote)
        when (HelpEntries.bootRow(LocalProbe.isTermuxBootInstalled(packageManager))) {
            BootRow.INSTALL_PLUGIN -> bootNote.setText(R.string.help_boot_note_missing)
            BootRow.COPY_START_COMMAND -> bootNote.setText(R.string.help_boot_note)
        }
        apiNote.setText(
            if (HelpEntries.apiRowInstalls(LocalProbe.isTermuxApiInstalled(packageManager))) {
                R.string.help_api_note_missing
            } else {
                R.string.help_api_note
            },
        )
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
