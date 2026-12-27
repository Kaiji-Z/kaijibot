package com.kaiji.launcher

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.widget.Toast
import com.kaiji.launcher.core.GatewayProfile
import com.kaiji.launcher.core.Reachability
import com.kaiji.launcher.core.pageUrlToWsUrl
import com.kaiji.launcher.core.wsUrlToPageUrl
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.URI
import java.net.Socket
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors

/**
 * The on-phone signals: is Termux installed, is its boot plugin installed, does the local
 * gateway answer on its port.
 */
object LocalProbe {
    const val TERMUX_PACKAGE = "com.termux"

    /**
     * Termux's plugins, bundled since 2026-12-27. They go with the Termux the launcher installs
     * (the GitHub build): every Termux app on a phone has to carry the same signature, and
     * F-Droid signs its own.
     */
    const val TERMUX_BOOT_PACKAGE = "com.termux.boot"
    const val TERMUX_API_PACKAGE = "com.termux.api"
    private const val GATEWAY_TIMEOUT_MS = 300

    fun isTermuxInstalled(pm: PackageManager): Boolean = isInstalled(pm, TERMUX_PACKAGE)

    fun isTermuxBootInstalled(pm: PackageManager): Boolean = isInstalled(pm, TERMUX_BOOT_PACKAGE)

    fun isTermuxApiInstalled(pm: PackageManager): Boolean = isInstalled(pm, TERMUX_API_PACKAGE)

    fun isInstalled(pm: PackageManager, packageName: String): Boolean = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(packageName, 0)
        }
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    }

    /** TCP connect to the page URL's port. Blocking: call it off the main thread. */
    fun isGatewayReachable(pageUrl: String, timeoutMs: Int = GATEWAY_TIMEOUT_MS): Boolean = try {
        val uri = URI(pageUrl)
        val port = if (uri.port > 0) uri.port else if (uri.scheme == "https") 443 else 80
        Socket().use { it.connect(InetSocketAddress("127.0.0.1", port), timeoutMs) }
        true
    } catch (_: IOException) {
        false
    } catch (_: IllegalArgumentException) {
        false
    }

    /**
     * Normalizes the debug-only `localUrl` extra (`http://127.0.0.1:18799` or `127.0.0.1:18799`)
     * into a page URL. Null when it is missing or unusable, so the default wins.
     */
    fun debugPageUrl(raw: String?): String? {
        val input = raw?.trim().orEmpty()
        if (input.isEmpty()) {
            return null
        }
        return try {
            val wsUrl = if (input.contains("://")) pageUrlToWsUrl(input) else "ws://$input"
            wsUrlToPageUrl(wsUrl)
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    // The gateway prints the on-phone shared token into its Control UI index page (spec §2.6
    // #6, a text contract). Two shapes are read here:
    //   location.hash="token=<tok>";                              the plain-open line, the only one a
    //                                                              published launcher scrapes
    //   var h=new URLSearchParams(…);h.set("token","<tok>");…     a deep link's own hash kept and
    //                                                              the token merged in (spec §9.6)
    private val sharedTokenPattern = Regex("""location\.hash="token=([^"]+)"|h\.set\("token","([^"]+)"\)""")

    /** The token in a served index page, or null. The value never goes into a log line. */
    internal fun sharedTokenIn(html: String): String? {
        val match = sharedTokenPattern.find(html) ?: return null
        return (match.groupValues[1].ifEmpty { match.groupValues[2] }).trim().ifEmpty { null }
    }

    /**
     * The gateway prints the shared `gateway.auth.token` into its Control UI index
     * page, but only for loopback clients — which this app is, for the on-phone gateway.
     * Blocking: call it off the main thread. The value never goes into a log line.
     */
    fun sharedTokenOf(pageUrl: String): String? {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(pageUrl).openConnection() as HttpURLConnection).apply {
                connectTimeout = 3_000
                readTimeout = 10_000
                instanceFollowRedirects = false
            }
            val html = connection.inputStream.bufferedReader().use { it.readText() }
            sharedTokenIn(html)
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        } finally {
            connection?.disconnect()
        }
    }
}

/** The remote signals: is Tailscale installed (and how old), does a saved gateway answer `GET <pageUrl>api/status`. */
object RemoteProbe {
    const val TAILSCALE_PACKAGE = "com.tailscale.ipn"
    private const val STATUS_TIMEOUT_MS = 3_000

    fun isTailscaleInstalled(pm: PackageManager): Boolean = LocalProbe.isInstalled(pm, TAILSCALE_PACKAGE)

    /** 0 when the package is not installed. */
    fun installedVersionCode(pm: PackageManager, packageName: String): Long = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pm.getPackageInfo(packageName, 0).longVersionCode
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(packageName, 0).versionCode.toLong()
        }
    } catch (_: PackageManager.NameNotFoundException) {
        0L
    }

    /** True while the installed Tailscale is older than the bundled one. */
    fun tailscaleUpdateAvailable(installedVersionCode: Long): Boolean =
        installedVersionCode in 1 until BuildConfig.TAILSCALE_VERSION_CODE

    fun statusUrl(pageUrl: String): String = pageUrl.trimEnd('/') + "/api/status"

    /**
     * True when the gateway answers within the timeout — with any status below 500, see
     * [Reachability]. Blocking: call it off the main thread.
     */
    fun isGatewayReachable(pageUrl: String, timeoutMs: Int = STATUS_TIMEOUT_MS): Boolean {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(statusUrl(pageUrl)).openConnection() as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = "GET"
                instanceFollowRedirects = false
                setRequestProperty("Connection", "close")
            }
            Reachability.statusCountsAsReachable(connection.responseCode)
        } catch (_: IOException) {
            false
        } catch (_: IllegalArgumentException) {
            false
        } finally {
            connection?.disconnect()
        }
    }

    /** Probes every gateway at once, so the whole check costs one timeout instead of one per gateway. */
    fun reachableIds(gateways: List<GatewayProfile>): Set<String> {
        if (gateways.isEmpty()) {
            return emptySet()
        }
        val pool = Executors.newFixedThreadPool(minOf(4, gateways.size))
        return try {
            gateways
                .associate { gateway -> gateway.id to pool.submit(Callable { isGatewayReachable(gateway.pageUrl) }) }
                .filterValues { future ->
                    try {
                        future.get()
                    } catch (_: ExecutionException) {
                        false
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        false
                    }
                }
                .keys
        } finally {
            pool.shutdownNow()
        }
    }
}

/** Saves what the user copied, so "copy the command" is one tap everywhere. */
fun Context.copyToClipboard(label: String, text: String, toast: String = "已复制") {
    val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    clipboard.setPrimaryClip(ClipData.newPlainText(label, text))
    Toast.makeText(this, toast, Toast.LENGTH_SHORT).show()
}

/** Opens another app by package name; false when it is not installed. */
fun Context.openApp(packageName: String): Boolean {
    val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return false
    return try {
        startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: Exception) {
        false
    }
}
