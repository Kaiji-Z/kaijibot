package com.kaiji.launcher

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.LayoutInflater
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanIntentResult
import com.journeyapps.barcodescanner.ScanOptions
import com.kaiji.launcher.core.GatewayProfile
import com.kaiji.launcher.core.HomeEntry
import com.kaiji.launcher.core.ManualEntry
import com.kaiji.launcher.core.ProfileCodec
import com.kaiji.launcher.core.RemoteEntry
import com.kaiji.launcher.core.RemoteState
import com.kaiji.launcher.core.SetupCodeDecoder
import java.util.Locale
import java.util.concurrent.Executors

/**
 * 远端：KaijiBot runs on a computer or server, reached over Tailscale Serve. The page shows
 * the next step for what it detects — install Tailscale, scan the QR, open Tailscale, or pick a
 * gateway — with one primary button. Everything that needs typing sits in the 「手动输入地址」 foldout.
 */
class RemoteActivity : AppCompatActivity() {

    companion object {
        /** Debug builds only: act as if this `kaijibot qr` setup code had been scanned. */
        const val EXTRA_SETUP_CODE = "setupCode"

        /** Debug builds only: skip the Tailscale check (the emulator cannot install it). */
        const val EXTRA_SKIP_TAILSCALE_CHECK = "skipTailscaleCheck"

        /**
         * Debug builds only: the manual foldout opens with this address already typed. The smoke
         * cannot type one — a Chinese IME turns the punctuation full-width.
         */
        const val EXTRA_DEBUG_ADDRESS = "debugAddress"
        const val COMMAND_SERVE = "kaijibot gateway --tailscale serve"
        const val COMMAND_QR = "kaijibot qr --full-scopes"
        private const val HELP_SEEN_KEY = "remoteHelpSeen"
        private const val STATE_MANUAL_EXPANDED = "manualExpanded"
        private const val STATE_HELP_EXPANDED = "helpExpanded"
        private const val RETRY_DELAY_MS = 3_000L
    }

    private lateinit var store: ProfileStore
    private lateinit var statusDot: View
    private lateinit var statusText: TextView
    private lateinit var descText: TextView
    private lateinit var primaryButton: Button
    private lateinit var openTailscaleButton: Button
    private lateinit var scanButton: Button
    private lateinit var helpToggleButton: Button
    private lateinit var helpFoldout: View
    private lateinit var manualToggleButton: Button
    private lateinit var manualFoldout: View
    private lateinit var manualAddress: EditText
    private lateinit var manualToken: EditText
    private lateinit var gatewayList: LinearLayout
    private lateinit var gatewayListTitle: View
    private val detector = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val retryRunnable = Runnable { detect() }
    private var generation = 0
    private var skipTailscaleCheck = false
    private var state = RemoteState.TAILSCALE_MISSING
    private var reachable: List<GatewayProfile> = emptyList()

    private val scanLauncher = registerForActivityResult(ScanContract()) { result: ScanIntentResult ->
        // A cancelled scan has no contents; anything else must decode into a KaijiBot setup code.
        val raw = result.contents ?: return@registerForActivityResult
        handleScanned(raw)
    }
    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            launchScanner()
        } else {
            Toast.makeText(this, R.string.scan_camera_denied, Toast.LENGTH_LONG).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_remote)
        store = ProfileStore(this)
        statusDot = findViewById(R.id.statusDot)
        statusText = findViewById(R.id.statusText)
        descText = findViewById(R.id.descText)
        primaryButton = findViewById(R.id.primaryButton)
        openTailscaleButton = findViewById(R.id.openTailscaleButton)
        scanButton = findViewById(R.id.scanButton)
        helpToggleButton = findViewById(R.id.helpToggleButton)
        helpFoldout = findViewById(R.id.helpFoldout)
        manualToggleButton = findViewById(R.id.manualToggleButton)
        manualFoldout = findViewById(R.id.manualFoldout)
        manualAddress = findViewById(R.id.manualAddress)
        manualToken = findViewById(R.id.manualToken)
        gatewayList = findViewById(R.id.gatewayList)
        gatewayListTitle = findViewById(R.id.gatewayListTitle)
        findViewById<TextView>(R.id.titleText).setText(R.string.remote_title)
        // The foldout shows the same commands its copy buttons copy.
        findViewById<TextView>(R.id.serveCommand).text = COMMAND_SERVE
        findViewById<TextView>(R.id.qrCommand).text = COMMAND_QR

        findViewById<View>(R.id.backButton).setOnClickListener { finish() }
        primaryButton.setOnClickListener { performPrimary() }
        openTailscaleButton.setOnClickListener { openTailscale() }
        scanButton.setOnClickListener { scan() }
        helpToggleButton.setOnClickListener { setHelpExpanded(helpFoldout.visibility != View.VISIBLE) }
        manualToggleButton.setOnClickListener { setManualExpanded(manualFoldout.visibility != View.VISIBLE) }
        findViewById<Button>(R.id.copyServe).setOnClickListener { copyToClipboard("KaijiBot", COMMAND_SERVE) }
        findViewById<Button>(R.id.copyQr).setOnClickListener { copyToClipboard("KaijiBot", COMMAND_QR) }
        findViewById<Button>(R.id.manualConnect).setOnClickListener { connectManual() }

        // A turn of the phone builds this screen again; the foldouts come back as the user left them.
        savedInstanceState?.let { saved ->
            setManualExpanded(saved.getBoolean(STATE_MANUAL_EXPANDED, false))
            setHelpExpanded(saved.getBoolean(STATE_HELP_EXPANDED, false))
        }

        if (DebugBuild.allowed(this)) {
            skipTailscaleCheck = intent.getBooleanExtra(EXTRA_SKIP_TAILSCALE_CHECK, false)
            intent.getStringExtra(EXTRA_SETUP_CODE)?.let { raw -> handleScanned(raw) }
            intent.getStringExtra(EXTRA_DEBUG_ADDRESS)?.let { manualAddress.setText(it) }
        }
    }

    override fun onResume() {
        super.onResume()
        detect()
    }

    override fun onPause() {
        generation += 1
        mainHandler.removeCallbacks(retryRunnable)
        super.onPause()
    }

    override fun onDestroy() {
        detector.shutdownNow()
        super.onDestroy()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(STATE_MANUAL_EXPANDED, manualFoldout.visibility == View.VISIBLE)
        outState.putBoolean(STATE_HELP_EXPANDED, helpFoldout.visibility == View.VISIBLE)
    }

    /** Detects Tailscale and the saved gateways; `GATEWAY_UNREACHABLE` re-runs this every 3 seconds. */
    private fun detect() {
        val gen = ++generation
        mainHandler.removeCallbacks(retryRunnable)
        val skip = skipTailscaleCheck
        detector.execute {
            val pm = packageManager
            val installedVersion = if (skip) Long.MAX_VALUE else RemoteProbe.installedVersionCode(pm, RemoteProbe.TAILSCALE_PACKAGE)
            val tailscaleInstalled = skip || installedVersion > 0L
            val updateAvailable = !skip && RemoteProbe.tailscaleUpdateAvailable(installedVersion)
            val gateways = store.allByRecency()
            val reachableIds = RemoteProbe.reachableIds(gateways)
            val reachableNow = gateways.filter { it.id in reachableIds }
            val next = RemoteEntry.state(tailscaleInstalled, gateways.isNotEmpty(), reachableNow.isNotEmpty())
            runOnUiThread {
                if (gen == generation && !isFinishing) {
                    render(next, gateways, reachableNow, updateAvailable)
                }
            }
        }
    }

    private fun render(next: RemoteState, gateways: List<GatewayProfile>, reachableNow: List<GatewayProfile>, updateAvailable: Boolean) {
        statusDot.showStateDot(HomeEntry.remoteDot(next))
        state = next
        reachable = reachableNow
        LauncherLog.event("REMOTE_STATE", "state" to next.name.lowercase(Locale.ROOT), "reachable" to reachableNow.size)
        gatewayList.removeAllViews()
        gateways.forEach { gatewayList.addView(gatewayRow(it, reachableNow)) }
        // Saved gateways are listed whenever there are any, reachable or not: an entry that no
        // longer answers is exactly the one the user needs to be able to remove.
        val listGateways = RemoteEntry.listsGateways(gateways.size)
        gatewayListTitle.visibility = if (listGateways) View.VISIBLE else View.GONE
        gatewayList.visibility = if (listGateways) View.VISIBLE else View.GONE
        // The three steps open by themselves once; nothing else moves the foldouts
        // (see RemoteEntry.opensHelp).
        if (RemoteEntry.opensHelp(next, helpNeverShown())) {
            setHelpExpanded(true)
        }
        when (next) {
            RemoteState.TAILSCALE_MISSING -> {
                statusText.text = getString(R.string.remote_status_tailscale_missing)
                descText.text = getString(R.string.remote_desc_tailscale_missing)
                primaryButton.setText(if (updateAvailable) R.string.remote_action_update_tailscale else R.string.remote_action_install_tailscale)
                openTailscaleButton.visibility = View.GONE
                scanButton.visibility = View.GONE
                helpToggleButton.visibility = View.GONE
                manualToggleButton.visibility = View.GONE
                // Nothing can be reached without Tailscale: both foldouts are put away.
                setHelpExpanded(false)
                setManualExpanded(false)
            }

            RemoteState.NO_GATEWAY -> {
                statusText.text = getString(R.string.remote_status_no_gateway)
                descText.text = getString(R.string.remote_desc_no_gateway)
                primaryButton.setText(R.string.remote_action_scan)
                openTailscaleButton.visibility = View.VISIBLE
                scanButton.visibility = View.GONE
                helpToggleButton.visibility = View.VISIBLE
                manualToggleButton.visibility = View.VISIBLE
            }

            RemoteState.GATEWAY_UNREACHABLE -> {
                val host = gateways.firstOrNull()?.host ?: ""
                statusText.text = getString(R.string.remote_status_unreachable)
                descText.text = getString(R.string.remote_desc_unreachable, host)
                primaryButton.setText(R.string.remote_action_open_tailscale)
                openTailscaleButton.visibility = View.GONE
                scanButton.visibility = View.VISIBLE
                helpToggleButton.visibility = View.VISIBLE
                manualToggleButton.visibility = View.VISIBLE
                // Retrying by itself: the primary button opens a gateway as soon as one answers.
                mainHandler.removeCallbacks(retryRunnable)
                mainHandler.postDelayed(retryRunnable, RETRY_DELAY_MS)
            }

            RemoteState.READY -> {
                val host = reachableNow.firstOrNull()?.host ?: ""
                statusText.text = getString(R.string.remote_status_ready, host)
                descText.text = getString(R.string.remote_desc_ready)
                primaryButton.text = getString(R.string.remote_action_open_gateway, host)
                openTailscaleButton.visibility = View.GONE
                scanButton.visibility = View.VISIBLE
                helpToggleButton.visibility = View.VISIBLE
                manualToggleButton.visibility = View.VISIBLE
            }
        }
    }

    private fun helpNeverShown(): Boolean = !getPreferences(MODE_PRIVATE).getBoolean(HELP_SEEN_KEY, false)

    /** The toggle names what it does: open the form, or put it away. */
    private fun setManualExpanded(expanded: Boolean) {
        manualFoldout.visibility = if (expanded) View.VISIBLE else View.GONE
        manualToggleButton.setText(if (expanded) R.string.remote_manual_hide else R.string.remote_manual_show)
    }

    private fun setHelpExpanded(expanded: Boolean) {
        helpFoldout.visibility = if (expanded) View.VISIBLE else View.GONE
        helpToggleButton.setText(if (expanded) R.string.remote_help_hide else R.string.remote_help_show)
        if (expanded) {
            getPreferences(MODE_PRIVATE).edit().putBoolean(HELP_SEEN_KEY, true).apply()
        }
    }

    private fun gatewayRow(profile: GatewayProfile, reachableNow: List<GatewayProfile>): View {
        val row = LayoutInflater.from(this).inflate(R.layout.item_gateway, gatewayList, false)
        val openedLast = profile.id == reachableNow.firstOrNull()?.id
        val note = RemoteEntry.rowNote(
            paired = profile.isPaired,
            reachable = reachableNow.any { it.id == profile.id },
            openedLast = openedLast,
        )
        row.findViewById<TextView>(R.id.gatewayHost).text = profile.host
        row.findViewById<TextView>(R.id.gatewaySub).text = when (note) {
            RemoteEntry.RowNote.UNREACHABLE -> getString(R.string.remote_row_unreachable)
            RemoteEntry.RowNote.UNPAIRED -> getString(R.string.remote_row_unpaired)
            RemoteEntry.RowNote.OPENED_LAST -> getString(R.string.remote_row_recent)
            RemoteEntry.RowNote.NONE -> ""
        }
        val notifySwitch = row.findViewById<SwitchCompat>(R.id.notifySwitch)
        notifySwitch.visibility = if (profile.isPaired) View.VISIBLE else View.GONE
        notifySwitch.setOnCheckedChangeListener(null)
        notifySwitch.isChecked = profile.notifyEnabled
        notifySwitch.setOnCheckedChangeListener { _, checked ->
            store.upsert(profile.copy(notifyEnabled = checked))
        }
        val removeButton = row.findViewById<Button>(R.id.removeButton)
        removeButton.setText(if (profile.isPaired) R.string.remote_row_unpair else R.string.remote_row_remove)
        removeButton.setOnClickListener { confirmRemove(profile, paired = profile.isPaired) }
        row.setOnClickListener {
            LauncherLog.action("REMOTE_ACTION", "OPEN_GATEWAY")
            GatewayActivity.open(this, profile.id)
        }
        return row
    }

    /** Unpairing costs a new QR scan on the computer, so it is never one mis-tap away. */
    private fun confirmRemove(profile: GatewayProfile, paired: Boolean) {
        AlertDialog.Builder(this)
            .setTitle(if (paired) R.string.remote_unpair_title else R.string.remote_remove_title)
            .setMessage(if (paired) R.string.remote_unpair_message else R.string.remote_remove_message)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(if (paired) R.string.remote_row_unpair else R.string.remote_row_remove) { _, _ ->
                LauncherLog.action("REMOTE_ACTION", if (paired) "UNPAIR" else "REMOVE")
                store.remove(profile.id)
                detect()
            }
            .show()
    }

    private fun performPrimary() {
        when (state) {
            RemoteState.TAILSCALE_MISSING -> {
                LauncherLog.action("REMOTE_ACTION", "INSTALL_TAILSCALE")
                BundledApkInstaller.install(this, R.raw.tailscale, "tailscale.apk", RemoteProbe.TAILSCALE_PACKAGE)
            }

            RemoteState.NO_GATEWAY -> scan()

            RemoteState.GATEWAY_UNREACHABLE -> openTailscale()

            RemoteState.READY -> reachable.firstOrNull()?.let { profile ->
                LauncherLog.action("REMOTE_ACTION", "OPEN_GATEWAY")
                GatewayActivity.open(this, profile.id)
            }
        }
    }

    private fun openTailscale() {
        LauncherLog.action("REMOTE_ACTION", "OPEN_TAILSCALE")
        if (!openApp(RemoteProbe.TAILSCALE_PACKAGE)) {
            Toast.makeText(this, R.string.remote_tailscale_missing, Toast.LENGTH_SHORT).show()
        }
    }

    private fun scan() {
        LauncherLog.action("REMOTE_ACTION", "SCAN_QR")
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchScanner()
        } else {
            cameraPermission.launch(Manifest.permission.CAMERA)
        }
    }

    private fun launchScanner() {
        try {
            scanLauncher.launch(
                ScanOptions()
                    .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt(getString(R.string.scan_prompt))
                    .setBeepEnabled(false),
            )
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.scan_no_camera, Toast.LENGTH_LONG).show()
        }
    }

    private fun handleScanned(raw: String) {
        val code = SetupCodeDecoder.decode(raw)
        LauncherLog.event("SCAN_RESULT", "ok" to (code != null))
        if (code == null) {
            Toast.makeText(this, R.string.scan_not_kaijibot, Toast.LENGTH_LONG).show()
            return
        }
        startActivity(PairingActivity.forSetupCode(this, raw.trim()))
    }

    /** The advanced path: an address by hand. With the gateway's token it pairs the same way the QR does. */
    private fun connectManual() {
        val wsUrl = ManualEntry.normalizeWsUrl(manualAddress.text.toString())
        if (wsUrl == null) {
            manualAddress.error = getString(R.string.manual_address_invalid)
            return
        }
        val sharedToken = manualToken.text.toString().trim()
        if (sharedToken.isEmpty()) {
            // Address only: the in-app Control UI does the pairing on its own; notifications wait for it.
            val profile = ProfileCodec.fromAddress(wsUrl, System.currentTimeMillis())
            store.upsert(profile)
            GatewayActivity.open(this, profile.id)
        } else {
            startActivity(PairingActivity.forManualEntry(this, wsUrl, sharedToken))
        }
    }
}
