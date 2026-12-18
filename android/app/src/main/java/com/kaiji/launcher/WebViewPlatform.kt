package com.kaiji.launcher

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.WebView
import android.webkit.WebViewClient
import com.kaiji.launcher.core.ClientMetadata

/**
 * What the embedded WebView reports as `navigator.platform`.
 *
 * The Control UI page claims `navigator.platform` and no device family, and the gateway pins a
 * paired device's metadata at approval: a connection that claims anything else has to be approved
 * again. The app's native client shares the page's identity, so it has to claim what the page
 * claims. The value is read once from a throwaway WebView and kept in preferences, and re-read
 * by [remember] whenever a Control UI page has finished loading (a WebView update may change it).
 *
 * Main thread only: both entry points are called from activities and services on the main thread.
 */
object WebViewPlatform {
    private const val PREFS = "kaiji_identity"
    private const val KEY = "webViewPlatform"

    /** The value the page is expected to claim; null before it was ever read. */
    fun saved(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)

    /** Calls [onReady] (main thread) with the value the Control UI page will claim. */
    @SuppressLint("SetJavaScriptEnabled")
    fun read(context: Context, onReady: (String) -> Unit) {
        saved(context)?.let {
            onReady(it)
            return
        }
        val appContext = context.applicationContext
        try {
            val webView = WebView(appContext)
            webView.settings.javaScriptEnabled = true
            webView.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    view.evaluateJavascript("navigator.platform") { raw ->
                        view.destroy()
                        onReady(store(appContext, raw) ?: ClientMetadata.FALLBACK_PLATFORM)
                    }
                }
            }
            webView.loadUrl("about:blank")
        } catch (e: Exception) {
            LauncherLog.warn("navigator.platform unavailable; claiming the fallback platform", e)
            onReady(ClientMetadata.FALLBACK_PLATFORM)
        }
    }

    /** Keeps the stored value equal to what [webView]'s page reports. */
    @SuppressLint("SetJavaScriptEnabled")
    fun remember(context: Context, webView: WebView) {
        webView.evaluateJavascript("navigator.platform") { raw -> store(context.applicationContext, raw) }
    }

    private fun store(context: Context, raw: String?): String? {
        val value = ClientMetadata.decodeWebViewPlatform(raw) ?: return null
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString(KEY, null) != value) {
            prefs.edit().putString(KEY, value).apply()
        }
        return value
    }
}
