package com.kaiji.launcher

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.Button
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import com.kaiji.launcher.core.ClientMetadata
import com.kaiji.launcher.core.ConnectInput
import com.kaiji.launcher.core.DeviceIdentity
import com.kaiji.launcher.core.GatewayAuth
import com.kaiji.launcher.core.GatewayClient
import com.kaiji.launcher.core.GatewayFrames
import com.kaiji.launcher.core.PairingPolicy
import com.kaiji.launcher.core.ProfileCodec
import com.kaiji.launcher.core.SetupCode
import com.kaiji.launcher.core.SetupCodeDecoder
import com.kaiji.launcher.core.hostOf

/**
 * Remote pairing (one approval on the remote computer). The native client connects with the
 * app's Ed25519 identity and the QR's bootstrap token, asking for the five scopes the in-app
 * Control UI needs. While the request is pending the screen shows the approval command and
 * retries every 3 seconds; once approved the gateway token is saved as a profile and the Control
 * UI opens on the spot.
 */
class PairingActivity : AppCompatActivity() {

    companion object {
        /** The QR's contents (a `kaijibot qr --full-scopes` setup code). */
        const val EXTRA_SETUP_CODE = "setupCode"

        /** The advanced path: a gateway address typed by hand plus its shared token. */
        const val EXTRA_WS_URL = "wsUrl"
        const val EXTRA_SHARED_TOKEN = "sharedToken"

        fun forSetupCode(context: Context, rawSetupCode: String): Intent =
            Intent(context, PairingActivity::class.java).putExtra(EXTRA_SETUP_CODE, rawSetupCode)

        fun forManualEntry(context: Context, wsUrl: String, sharedToken: String): Intent =
            Intent(context, PairingActivity::class.java)
                .putExtra(EXTRA_WS_URL, wsUrl)
                .putExtra(EXTRA_SHARED_TOKEN, sharedToken)
    }

    /** `PAIR_FAIL reason=<name>`; [UNREACHABLE] keeps retrying, the others end the attempt. */
    private enum class Reason { BOOTSTRAP_INVALID, TIMEOUT, UNREACHABLE, REFUSED }

    private enum class Phase { CONNECTING, WAITING, UNREACHABLE, FAILED, DONE }

    private data class Target(val wsUrl: String, val auth: GatewayAuth, val expiresAtMs: Long?) {
        val host: String = hostOf(wsUrl)
    }

    private lateinit var titleText: TextView
    private lateinit var statusText: TextView
    private lateinit var commandBlock: View
    private lateinit var commandText: TextView
    private lateinit var hintText: TextView
    private lateinit var openTailscaleButton: Button
    private lateinit var rescanButton: Button
    private val handler = Handler(Looper.getMainLooper())
    private val retryRunnable = Runnable { connect() }

    private var target: Target? = null
    private var identity: DeviceIdentity? = null
    private var client: GatewayClient? = null
    private var startedAtMs = 0L
    private var currentRequestId: String? = null
    private var claimedPlatform: String? = null
    private var attemptGotResult = false
    private var phase = Phase.CONNECTING

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_pairing)
        titleText = findViewById(R.id.titleText)
        statusText = findViewById(R.id.statusText)
        commandBlock = findViewById(R.id.commandBlock)
        commandText = findViewById(R.id.commandText)
        hintText = findViewById(R.id.hintText)
        openTailscaleButton = findViewById(R.id.openTailscaleButton)
        rescanButton = findViewById(R.id.rescanButton)

        target = readTarget()
        val current = target
        if (current == null) {
            Toast.makeText(this, R.string.scan_not_kaijibot, Toast.LENGTH_LONG).show()
            finish()
            return
        }
        titleText.text = getString(R.string.pairing_title, current.host)
        statusText.text = getString(R.string.pairing_connecting, current.host)
        findViewById<View>(R.id.backButton).setOnClickListener { finish() }
        rescanButton.setOnClickListener { finish() }
        openTailscaleButton.setOnClickListener { openTailscale() }
        findViewById<Button>(R.id.copyButton).setOnClickListener {
            copyToClipboard("KaijiBot", PairingPolicy.approvalCommand(currentRequestId))
        }
        startedAtMs = System.currentTimeMillis()

        // The identity may touch the keystore on first use: load it off the main thread.
        Thread {
            val loaded = try {
                AndroidIdentityStore.get(this).getOrCreate()
            } catch (e: Exception) {
                LauncherLog.warn("device identity unavailable", e)
                runOnUiThread {
                    if (!isFinishing) {
                        fail(Reason.REFUSED, getString(R.string.pairing_identity_unavailable))
                    }
                }
                return@Thread
            }
            runOnUiThread {
                if (isFinishing || phase == Phase.FAILED) {
                    return@runOnUiThread
                }
                identity = loaded
                connect()
            }
        }.start()
    }

    private fun readTarget(): Target? {
        intent.getStringExtra(EXTRA_SETUP_CODE)?.let { raw ->
            val code = SetupCodeDecoder.decode(raw) ?: return null
            return Target(code.gatewayWsUrl, GatewayAuth.BootstrapToken(code.bootstrapToken), code.expiresAtMs)
        }
        val wsUrl = intent.getStringExtra(EXTRA_WS_URL) ?: return null
        val sharedToken = intent.getStringExtra(EXTRA_SHARED_TOKEN) ?: return null
        return Target(wsUrl, GatewayAuth.SharedToken(sharedToken), null)
    }

    override fun onDestroy() {
        handler.removeCallbacks(retryRunnable)
        client?.close()
        client = null
        super.onDestroy()
    }

    private fun connect() {
        val current = target ?: return
        val deviceIdentity = identity ?: return
        if (phase == Phase.DONE || phase == Phase.FAILED) {
            return
        }
        if (PairingPolicy.isExpired(startedAtMs, System.currentTimeMillis(), current.expiresAtMs)) {
            fail(Reason.TIMEOUT, null)
            return
        }
        // The approval pins this connection's metadata, so it must claim what the Control UI page claims.
        val platform = claimedPlatform
        if (platform == null) {
            WebViewPlatform.read(this) { value ->
                claimedPlatform = value
                connect()
            }
            return
        }
        attemptGotResult = false
        val fresh = GatewayClient()
        client = fresh
        fresh.connect(
            current.wsUrl,
            ConnectInput(
                identity = deviceIdentity,
                auth = current.auth,
                nonce = "",
                signedAtMs = 0L,
                displayName = getString(R.string.client_display_name),
                appVersion = BuildConfig.VERSION_NAME,
                platform = platform,
                deviceFamily = ClientMetadata.NO_DEVICE_FAMILY,
            ),
            listenerFor(fresh),
        )
    }

    /** Callbacks are tagged with their connection, so a late callback from a replaced one is dropped. */
    private fun listenerFor(source: GatewayClient) = object : GatewayClient.Listener {
        override fun onConnectResult(result: GatewayFrames.ConnectResult) {
            runOnUiThread {
                if (source !== client) {
                    return@runOnUiThread
                }
                attemptGotResult = true
                onResult(result)
            }
        }

        override fun onClosed(code: Int, reason: String) {
            runOnUiThread {
                if (source !== client) {
                    return@runOnUiThread
                }
                onConnectionClosed()
            }
        }
    }

    private fun onResult(result: GatewayFrames.ConnectResult) {
        val current = target ?: return
        when (result) {
            is GatewayFrames.ConnectResult.Ok -> onPaired(result)

            is GatewayFrames.ConnectResult.PairingRequired -> {
                if (PairingPolicy.isExpired(startedAtMs, System.currentTimeMillis(), current.expiresAtMs)) {
                    fail(Reason.TIMEOUT, null)
                    return
                }
                currentRequestId = result.requestId
                LauncherLog.event("PAIR_WAIT", "requestId" to result.requestId.orEmpty())
                showWaiting(current.host)
                scheduleRetry()
            }

            GatewayFrames.ConnectResult.BootstrapInvalid -> fail(Reason.BOOTSTRAP_INVALID, null)

            is GatewayFrames.ConnectResult.Refused -> {
                val detail = listOfNotNull(result.code, result.detailCode).joinToString(" / ")
                fail(Reason.REFUSED, "$detail: ${result.message}")
            }
        }
    }

    /** Closed without an answer to `connect`: the host could not be reached at all. */
    private fun onConnectionClosed() {
        if (attemptGotResult || phase == Phase.DONE || phase == Phase.FAILED) {
            return
        }
        val current = target ?: return
        if (PairingPolicy.isExpired(startedAtMs, System.currentTimeMillis(), current.expiresAtMs)) {
            fail(Reason.TIMEOUT, null)
            return
        }
        if (phase != Phase.UNREACHABLE) {
            phase = Phase.UNREACHABLE
            LauncherLog.event("PAIR_FAIL", "reason" to Reason.UNREACHABLE.name)
        }
        commandBlock.visibility = View.GONE
        hintText.visibility = View.GONE
        openTailscaleButton.visibility = View.VISIBLE
        rescanButton.visibility = View.VISIBLE
        statusText.text = getString(R.string.pairing_unreachable, current.host)
        scheduleRetry()
    }

    private fun showWaiting(host: String) {
        phase = Phase.WAITING
        openTailscaleButton.visibility = View.GONE
        rescanButton.visibility = View.GONE
        statusText.text = getString(R.string.pairing_waiting, host)
        commandText.text = PairingPolicy.approvalCommand(currentRequestId)
        commandBlock.visibility = View.VISIBLE
        hintText.visibility = View.VISIBLE
    }

    private fun scheduleRetry() {
        handler.removeCallbacks(retryRunnable)
        handler.postDelayed(retryRunnable, PairingPolicy.RETRY_DELAY_MS)
    }

    private fun onPaired(result: GatewayFrames.ConnectResult.Ok) {
        val current = target ?: return
        val deviceIdentity = identity ?: return
        phase = Phase.DONE
        handler.removeCallbacks(retryRunnable)
        client?.close()
        client = null
        // A gateway token is what makes notifications possible; an empty one means the page pairs itself.
        val profile = ProfileCodec.fromSetupCode(
            SetupCode(gatewayWsUrl = current.wsUrl, bootstrapToken = ""),
            deviceToken = result.deviceToken.orEmpty(),
            scopes = result.scopes,
            nowMs = System.currentTimeMillis(),
        )
        ProfileStore(this).upsert(profile)
        LauncherLog.event("PAIR_OK", "deviceId" to deviceIdentity.deviceId.take(12), "scopes" to result.scopes.size)
        GatewayActivity.open(this, profile.id)
        finish()
    }

    private fun fail(reason: Reason, detail: String?) {
        if (phase == Phase.DONE) {
            return
        }
        phase = Phase.FAILED
        handler.removeCallbacks(retryRunnable)
        client?.close()
        client = null
        LauncherLog.event("PAIR_FAIL", "reason" to reason.name)
        commandBlock.visibility = View.GONE
        hintText.visibility = View.GONE
        openTailscaleButton.visibility = View.GONE
        rescanButton.visibility = View.VISIBLE
        statusText.text = when (reason) {
            Reason.BOOTSTRAP_INVALID -> getString(R.string.pairing_invalid)
            Reason.TIMEOUT -> getString(R.string.pairing_timeout)
            Reason.UNREACHABLE -> getString(R.string.pairing_unreachable, target?.host ?: "")
            Reason.REFUSED -> getString(R.string.pairing_refused, detail ?: "")
        }
    }

    private fun openTailscale() {
        LauncherLog.action("REMOTE_ACTION", "OPEN_TAILSCALE")
        if (!openApp(RemoteProbe.TAILSCALE_PACKAGE)) {
            Toast.makeText(this, R.string.remote_tailscale_missing, Toast.LENGTH_SHORT).show()
        }
    }
}
