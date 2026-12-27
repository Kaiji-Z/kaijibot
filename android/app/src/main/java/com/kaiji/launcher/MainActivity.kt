package com.kaiji.launcher

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.kaiji.launcher.core.GatewayLinks
import com.kaiji.launcher.core.GatewayProfile
import com.kaiji.launcher.core.HomeEntry
import com.kaiji.launcher.core.LocalEntry
import com.kaiji.launcher.core.LocalState
import com.kaiji.launcher.core.RemoteEntry
import com.kaiji.launcher.core.RemoteState
import java.util.Locale
import java.util.concurrent.Executors

/**
 * The first screen: one question — 「KaijiBot 安装在哪里？」 — and two fixed answers.
 * Each answer shows what was detected for it and leads into its own guide; a ready answer also
 * carries its open button, so a phone that is set up reaches the Control UI in one tap. No
 * first-run wizard: the question comes back on every launch.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var localStatus: TextView
    private lateinit var remoteStatus: TextView
    private lateinit var localDot: View
    private lateinit var remoteDot: View
    private lateinit var localOpen: Button
    private lateinit var remoteOpen: Button
    /** The most recently used saved gateway that answered; the remote answer opens it when shown. */
    private var reachableFromHome: GatewayProfile? = null
    private val detector = Executors.newSingleThreadExecutor()
    private var generation = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Debug builds only: the smoke scripts enter a guide through the exported launcher activity.
        if (savedInstanceState == null && DebugBuild.allowed(this)) {
            debugRoute(intent)?.let {
                startActivity(it)
                finish()
                return
            }
        }
        setContentView(R.layout.activity_main)
        localStatus = findViewById(R.id.localStatus)
        remoteStatus = findViewById(R.id.remoteStatus)
        localDot = findViewById(R.id.localDot)
        remoteDot = findViewById(R.id.remoteDot)
        localOpen = findViewById(R.id.localOpen)
        remoteOpen = findViewById(R.id.remoteOpen)
        findViewById<View>(R.id.localButton).setOnClickListener { startActivity(Intent(this, LocalActivity::class.java)) }
        findViewById<View>(R.id.remoteButton).setOnClickListener { startActivity(Intent(this, RemoteActivity::class.java)) }
        findViewById<View>(R.id.helpButton).setOnClickListener { startActivity(Intent(this, HelpActivity::class.java)) }
        localOpen.setOnClickListener {
            LauncherLog.action("HOME_ACTION", "OPEN_LOCAL")
            GatewayActivity.open(this, GatewayLinks.LOCAL_PROFILE_ID)
        }
        remoteOpen.setOnClickListener {
            reachableFromHome?.let { profile ->
                LauncherLog.action("HOME_ACTION", "OPEN_REMOTE")
                GatewayActivity.open(this, profile.id)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (!isFinishing) {
            detect()
        }
    }

    override fun onDestroy() {
        detector.shutdownNow()
        super.onDestroy()
    }

    /** Both answers are re-detected on every return to this screen, off the main thread. */
    private fun detect() {
        val gen = ++generation
        localStatus.text = getString(R.string.detecting)
        remoteStatus.text = getString(R.string.detecting)
        val pm = packageManager
        detector.execute {
            val local = LocalEntry.state(
                termuxInstalled = LocalProbe.isTermuxInstalled(pm),
                termuxBootInstalled = LocalProbe.isTermuxBootInstalled(pm),
                gatewayReachable = LocalProbe.isGatewayReachable(GatewayLinks.LOCAL_PAGE_URL),
            )
            val gateways = ProfileStore(this@MainActivity).allByRecency()
            val reachableIds = RemoteProbe.reachableIds(gateways)
            val reachable = gateways.filter { it.id in reachableIds }
            val remote = RemoteEntry.state(
                tailscaleInstalled = RemoteProbe.isTailscaleInstalled(pm),
                hasSavedGateway = gateways.isNotEmpty(),
                anyGatewayReachable = reachable.isNotEmpty(),
            )
            runOnUiThread {
                if (gen == generation && !isFinishing) {
                    render(local, remote, reachable.firstOrNull())
                }
            }
        }
    }

    private fun render(local: LocalState, remote: RemoteState, reachableProfile: GatewayProfile?) {
        reachableFromHome = reachableProfile
        localStatus.text = getString(
            when (local) {
                LocalState.TERMUX_MISSING -> R.string.local_status_termux_missing
                LocalState.TERMUX_BOOT_MISSING -> R.string.local_status_termux_boot_missing
                LocalState.GATEWAY_DOWN -> R.string.local_status_gateway_down
                LocalState.READY -> R.string.local_status_ready
            },
        )
        remoteStatus.text = getString(
            when (remote) {
                RemoteState.TAILSCALE_MISSING -> R.string.remote_status_tailscale_missing
                RemoteState.NO_GATEWAY -> R.string.remote_status_no_gateway
                RemoteState.GATEWAY_UNREACHABLE -> R.string.remote_status_unreachable
                RemoteState.READY -> R.string.remote_status_ready
            },
            reachableProfile?.host ?: "",
        )
        localDot.showStateDot(HomeEntry.localDot(local))
        remoteDot.showStateDot(HomeEntry.remoteDot(remote))
        // A ready answer opens the Control UI from here; the tile itself still leads into its guide.
        localOpen.visibility = visibility(HomeEntry.opensDirectly(local))
        remoteOpen.visibility = visibility(HomeEntry.opensDirectly(remote))
        localOpen.contentDescription = getString(R.string.home_open_local_desc)
        remoteOpen.contentDescription = getString(R.string.home_open_remote_desc, reachableProfile?.host ?: "")
        LauncherLog.event(
            "HOME",
            "local" to local.name.lowercase(Locale.ROOT),
            "remote" to remote.name.lowercase(Locale.ROOT),
        )
    }

    private fun visibility(shown: Boolean): Int = if (shown) View.VISIBLE else View.GONE

    /**
     * `am start --activity-clear-top -n com.kaiji.launcher/.MainActivity --es debugScreen <local|remote|gateway> …`
     * enters a guide directly with the other debug extras. Ignored by release builds; the other
     * activities stay unexported so no other app can start pairing. Without `--activity-clear-top`
     * a start while this screen is already on top only brings the task forward: the running
     * instance gets no new intent on Android 16 (measured), so the route would not run.
     */
    private fun debugRoute(source: Intent): Intent? {
        val screen = source.getStringExtra("debugScreen") ?: return null
        val target = when (screen) {
            "local" -> Intent(this, LocalActivity::class.java)
                .putExtra(LocalActivity.EXTRA_LOCAL_URL, source.getStringExtra(LocalActivity.EXTRA_LOCAL_URL))
                .putExtra(LocalActivity.EXTRA_SKIP_CHECKS, source.getBooleanExtra(LocalActivity.EXTRA_SKIP_CHECKS, false))

            "remote" -> Intent(this, RemoteActivity::class.java)
                .putExtra(RemoteActivity.EXTRA_SETUP_CODE, source.getStringExtra(RemoteActivity.EXTRA_SETUP_CODE))
                .putExtra(
                    RemoteActivity.EXTRA_SKIP_TAILSCALE_CHECK,
                    source.getBooleanExtra(RemoteActivity.EXTRA_SKIP_TAILSCALE_CHECK, false),
                )
                .putExtra(RemoteActivity.EXTRA_DEBUG_ADDRESS, source.getStringExtra(RemoteActivity.EXTRA_DEBUG_ADDRESS))

            "gateway" -> Intent(this, GatewayActivity::class.java)
                .putExtra(GatewayActivity.EXTRA_PROFILE_ID, source.getStringExtra(GatewayActivity.EXTRA_PROFILE_ID))
                .putExtra(GatewayActivity.EXTRA_SESSION_KEY, source.getStringExtra(GatewayActivity.EXTRA_SESSION_KEY))
                .putExtra(GatewayActivity.EXTRA_LOCAL_URL, source.getStringExtra(GatewayActivity.EXTRA_LOCAL_URL))

            else -> null
        }
        return target
    }
}
