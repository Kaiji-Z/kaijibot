package com.kaiji.launcher

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.kaiji.launcher.core.GatewayLinks
import com.kaiji.launcher.core.GatewayProfile
import com.kaiji.launcher.core.IdentityCodec
import com.kaiji.launcher.core.PageBack
import com.kaiji.launcher.core.PageBackAction
import com.kaiji.launcher.service.NotificationService
import org.json.JSONObject

/**
 * The in-app Control UI: one full-screen WebView per gateway.
 *
 * - On-phone gateway: the page is loaded as is. The gateway hands its shared token to loopback
 *   pages itself and the page makes its own device identity.
 * - Remote, paired gateway: the app's device identity is seeded into the page's localStorage
 *   first, then the page opens with `#token=<deviceToken>` — the same identity the native client
 *   paired with, so one approval covers both.
 */
class GatewayActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_PROFILE_ID = "profileId"
        const val EXTRA_SESSION_KEY = "sessionKey"
        const val EXTRA_ATTENTION_ID = "attentionId"

        /** Debug builds only: the on-phone gateway's page URL (the isolated smoke gateway). */
        const val EXTRA_LOCAL_URL = "localUrl"

        /** The name the page's channel is exposed under (`ui/src/app/launcher-bridge.ts`). */
        const val LAUNCHER_BRIDGE = "KaijiLauncher"

        fun open(context: Context, profileId: String, sessionKey: String? = null, localPageUrl: String? = null) {
            context.startActivity(intent(context, profileId, sessionKey, localPageUrl))
        }

        /** What a notification's deep link starts: the gateway's page, landed in that conversation —
         * or, with an [attentionId], on that "needs you" item (T6.1 K2). */
        fun intent(
            context: Context,
            profileId: String,
            sessionKey: String?,
            localPageUrl: String? = null,
            attentionId: String? = null,
        ): Intent =
            Intent(context, GatewayActivity::class.java)
                .putExtra(EXTRA_PROFILE_ID, profileId)
                // One page per app: a gateway that is already open takes the intent (onNewIntent)
                // instead of a second WebView stacking on top of the first.
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .apply {
                    if (sessionKey != null) {
                        putExtra(EXTRA_SESSION_KEY, sessionKey)
                    }
                    if (localPageUrl != null) {
                        putExtra(EXTRA_LOCAL_URL, localPageUrl)
                    }
                    if (attentionId != null) {
                        putExtra(EXTRA_ATTENTION_ID, attentionId)
                    }
                }
    }

    private lateinit var webView: WebView
    private lateinit var progress: ProgressBar
    private lateinit var failurePanel: View
    private lateinit var profile: GatewayProfile
    private var debugLocalPageUrl: String? = null
    private var requestedSession: String? = null
    private var requestedAttentionId: String? = null
    private var seedPending = false
    private var uploadCallback: ValueCallback<Array<Uri>>? = null
    private var pendingMicrophone: PermissionRequest? = null
    private val isLocal: Boolean get() = profile.id == GatewayLinks.LOCAL_PROFILE_ID

    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        uploadCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        uploadCallback = null
    }
    private val microphonePermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = pendingMicrophone
        pendingMicrophone = null
        if (request != null) {
            if (granted) request.grant(request.resources) else request.deny()
        }
    }
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val profileId = intent.getStringExtra(EXTRA_PROFILE_ID) ?: GatewayLinks.LOCAL_PROFILE_ID
        if (DebugBuild.allowed(this)) {
            debugLocalPageUrl = LocalProbe.debugPageUrl(intent.getStringExtra(EXTRA_LOCAL_URL))
        }
        profile = if (profileId == GatewayLinks.LOCAL_PROFILE_ID) {
            GatewayLinks.localProfile(debugLocalPageUrl ?: GatewayLinks.LOCAL_PAGE_URL)
        } else {
            ProfileStore(this).get(profileId) ?: run {
                Toast.makeText(this, R.string.gateway_missing, Toast.LENGTH_SHORT).show()
                finish()
                return
            }
        }
        requestedSession = intent.getStringExtra(EXTRA_SESSION_KEY)
        requestedAttentionId = intent.getStringExtra(EXTRA_ATTENTION_ID)
        setContentView(R.layout.activity_gateway)
        webView = findViewById(R.id.webView)
        // The page paints in the theme's own ground, not in a white flash before it loads.
        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.surface0))
        progress = findViewById(R.id.progress)
        failurePanel = findViewById(R.id.failurePanel)
        findViewById<View>(R.id.retryButton).setOnClickListener { load() }
        // The line's format is a smoke-script contract (K4), built and unit-tested in GatewayLinks.
        GatewayLinks.deeplinkLogFields(profile.id, requestedSession, requestedAttentionId)?.let {
            LauncherLog.event("OPEN_DEEPLINK", *it)
        }
        configureWebView()
        // System back follows the page on screen, never the WebView's history (PageBack). The
        // history used to decide: every tab tapped and every conversation switched added an
        // entry, so back went back one entry per press for as many presses as taps, and the
        // screen beneath was out of reach (2026-12-25).
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    // The page closes what lies on top of it first — a sheet, a menu — and the
                    // answer comes back in a later callback on this thread (PageBack). A second
                    // press while the first is out waiting is dropped.
                    if (backPending) {
                        return
                    }
                    backPending = true
                    webView.evaluateJavascript(PageBack.ASK_PAGE_SCRIPT) { answer ->
                        backPending = false
                        if (PageBack.pageTookTheBack(answer)) {
                            return@evaluateJavascript
                        }
                        when (PageBack.resolve(profile.pageUrl, webView.url, earlierPageUrl())) {
                            PageBackAction.UP_ONE_PAGE -> webView.goBack()
                            PageBackAction.OPEN_APP_ROOT -> load()
                            PageBackAction.LEAVE_PAGE -> leavePage()
                        }
                    }
                }
            },
        )
        load()
    }

    /**
     * A notification's deep link arrives here when a page is already open. The new intent decides
     * everything — the gateway, the conversation, the item — so the page is built again from it.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        recreate()
    }

    override fun onResume() {
        super.onResume()
        ForegroundState.enter(profile.id)
        if (!isLocal) {
            ProfileStore(this).markOpened(profile.id)
        }
        NotificationService.cancelMessages(this, profile.id)
        askNotificationPermissionOnce()
        // The notification service follows whichever gateway was opened last.
        NotificationService.follow(this, profile.id, debugLocalPageUrl)
    }

    override fun onPause() {
        ForegroundState.leave(profile.id)
        super.onPause()
    }

    override fun onDestroy() {
        SeedPage.disarm()
        uploadCallback?.onReceiveValue(null)
        uploadCallback = null
        pendingMicrophone = null
        webView.destroy()
        super.onDestroy()
    }

    /** The entry before the page on screen: where 「up one page」 would go. [PageBack] decides
     *  whether it is worth going to — a page of this app the user saw, not the blank page or the
     *  seed page. */
    private fun earlierPageUrl(): String? {
        if (!webView.canGoBack()) {
            return null
        }
        val history = webView.copyBackForwardList()
        return history.getItemAtIndex(history.currentIndex - 1)?.url
    }

    /**
     * Off the page, to the screen beneath. There is none when this activity is the root of its
     * task: a notification's deep link starts it that way whenever the app had no task (the user
     * had left it), and back then went straight to the phone's home screen — the launcher's own
     * first screen was reachable from everywhere but here (2026-12-25). It is opened in place.
     */
    private fun leavePage() {
        if (isTaskRoot) {
            startActivity(Intent(this, MainActivity::class.java))
        }
        finish()
    }

    /** Android 13+ asks for notification permission the first time a gateway page opens. */
    private fun askNotificationPermissionOnce() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return
        }
        val prefs = getSharedPreferences(NOTIFICATION_PREFS, MODE_PRIVATE)
        if (prefs.getBoolean(KEY_NOTIFICATION_ASKED, false)) {
            return
        }
        prefs.edit().putBoolean(KEY_NOTIFICATION_ASKED, true).apply()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun load() {
        failurePanel.visibility = View.GONE
        if (isLocal) {
            loadPage()
            return
        }
        seedPending = true
        SeedPage.arm(GatewayLinks.seedUrl(profile.pageUrl))
        webView.loadUrl(GatewayLinks.seedUrl(profile.pageUrl))
    }

    private fun loadPage() {
        val url = GatewayLinks.pageFor(profile, requestedSession, requestedAttentionId)
        requestedSession = null
        requestedAttentionId = null
        LauncherLog.event("WEB_LOAD", "url" to GatewayLinks.logSafe(url))
        webView.loadUrl(url)
    }

    /** Writes the app's device identity into the page's localStorage, then loads the page. */
    private fun seedIdentity(view: WebView) {
        Thread {
            val record = try {
                IdentityCodec.toJson(AndroidIdentityStore.get(this).getOrCreate(), System.currentTimeMillis())
            } catch (e: Exception) {
                LauncherLog.warn("device identity unavailable; the page will make its own", e)
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        SeedPage.disarm()
                        loadPage()
                    }
                }
                return@Thread
            }
            val script = "localStorage.setItem(${JSONObject.quote(GatewayLinks.IDENTITY_STORAGE_KEY)}, ${JSONObject.quote(record)}); 'ok'"
            runOnUiThread {
                if (isFinishing || isDestroyed) {
                    return@runOnUiThread
                }
                view.evaluateJavascript(script) {
                    LauncherLog.event("WEB_SEEDED", "origin" to GatewayLinks.originOf(profile.pageUrl))
                    SeedPage.disarm()
                    loadPage()
                }
            }
        }.start()
    }

    /** A press of the back key is out, waiting for the page's answer (see `handleOnBackPressed`). */
    private var backPending = false

    private fun configureWebView() {
        if (DebugBuild.allowed(this)) {
            // Debuggable builds only: the smoke scripts read page state through the DevTools protocol.
            WebView.setWebContentsDebuggingEnabled(true)
        }
        // The page's channel to the launcher (`ui/src/app/launcher-bridge.ts`): one method, and
        // it only leaves the page — the same as the back key on a tab's front page — so the
        // launcher's own front screen is one press away from the page's top bar. Nothing a
        // script could read or change. Must stand before the first page loads.
        webView.addJavascriptInterface(
            object {
                @JavascriptInterface
                fun showHome() {
                    runOnUiThread {
                        if (!isFinishing && !isDestroyed) {
                            leavePage()
                        }
                    }
                }
            },
            LAUNCHER_BRIDGE,
        )
        // The Control UI's service worker must not be the one answering the seed page.
        SeedPage.install()
        val pageScheme = Uri.parse(profile.pageUrl).scheme ?: "https"
        val pageHost = Uri.parse(profile.pageUrl).host ?: ""
        val seedUrl = GatewayLinks.seedUrl(profile.pageUrl)
        webView.settings.apply {
            javaScriptEnabled = true
            // Without DOM storage the Control UI regenerates its identity on every load.
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportMultipleWindows(false)
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                // The seed page shares the gateway's origin, so its localStorage is the Control UI's.
                if (request.url.toString() == seedUrl) {
                    return SeedPage.response()
                }
                return null
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                val scheme = url.scheme ?: return false
                if (scheme == pageScheme && url.host == pageHost) {
                    return false
                }
                // Anything that leaves the gateway goes to the system browser, never to this WebView.
                if (request.isForMainFrame && (scheme == "http" || scheme == "https")) {
                    openInBrowser(url)
                    return true
                }
                return request.isForMainFrame && scheme !in SAFE_SCHEMES
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (seedPending && GatewayLinks.isSeedDocument(profile.pageUrl, url)) {
                    seedPending = false
                    seedIdentity(view)
                    return
                }
                if (Uri.parse(url).host == pageHost) {
                    // The page reports the platform that both it and the native client claim.
                    WebViewPlatform.remember(this@GatewayActivity, view)
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                if (request.isForMainFrame) {
                    showFailure()
                }
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                if (request.isForMainFrame) {
                    showFailure()
                }
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                progress.progress = newProgress
                progress.visibility = if (newProgress >= 100) View.INVISIBLE else View.VISIBLE
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                uploadCallback?.onReceiveValue(null)
                uploadCallback = filePathCallback
                return try {
                    fileChooser.launch(fileChooserParams.createIntent())
                    true
                } catch (_: ActivityNotFoundException) {
                    uploadCallback = null
                    false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                if (!request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                    request.deny()
                    return
                }
                pendingMicrophone = request
                if (ContextCompat.checkSelfPermission(this@GatewayActivity, Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED
                ) {
                    pendingMicrophone = null
                    request.grant(request.resources)
                } else {
                    microphonePermission.launch(Manifest.permission.RECORD_AUDIO)
                }
            }
        }
    }

    private fun openInBrowser(url: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.gateway_no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    private fun showFailure() {
        LauncherLog.event("WEB_FAIL", "url" to GatewayLinks.logSafe(profile.pageUrl))
        progress.visibility = View.INVISIBLE
        findViewById<android.widget.TextView>(R.id.failureText).text =
            if (isLocal) getString(R.string.gateway_fail_local) else getString(R.string.gateway_fail_remote, profile.host)
        failurePanel.visibility = View.VISIBLE
    }

    private val SAFE_SCHEMES = setOf("about", "blob", "data", "javascript")
}

private const val NOTIFICATION_PREFS = "kaiji_ui"
private const val KEY_NOTIFICATION_ASKED = "notificationPermissionAsked"
