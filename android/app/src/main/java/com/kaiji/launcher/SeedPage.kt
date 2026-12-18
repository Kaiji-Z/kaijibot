package com.kaiji.launcher

import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream

/**
 * The blank page the app's device identity is written from. It lives on the gateway's own origin,
 * so its localStorage is the Control UI's.
 *
 * Once the Control UI has loaded once, its service worker answers every navigation on that origin
 * itself, and a service worker's fetch never reaches `WebViewClient.shouldInterceptRequest`. The
 * process-wide service worker client answers the seed page as well, so that fetch gets the same
 * blank page instead of the real app booting under the seed path.
 */
object SeedPage {
    private const val HTML = "<!doctype html><html><body></body></html>"

    /** The seed URL the service worker client answers; null while no seed navigation is pending. */
    @Volatile
    private var armedUrl: String? = null

    private var installed = false

    /** Installs the service worker client, once per process. Call on the main thread. */
    fun install() {
        if (installed) {
            return
        }
        installed = true
        ServiceWorkerController.getInstance().setServiceWorkerClient(
            object : ServiceWorkerClient() {
                override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? {
                    val seedUrl = armedUrl
                    if (seedUrl == null || request.url.toString() != seedUrl) {
                        return null
                    }
                    return response()
                }
            },
        )
    }

    /** Lets the service worker client answer [seedUrl] until [disarm]. */
    fun arm(seedUrl: String) {
        armedUrl = seedUrl
    }

    fun disarm() {
        armedUrl = null
    }

    fun response(): WebResourceResponse = WebResourceResponse(
        "text/html",
        "utf-8",
        200,
        "OK",
        emptyMap(),
        ByteArrayInputStream(HTML.toByteArray(Charsets.UTF_8)),
    )
}
