package com.kaiji.launcher.core

import java.net.URI
import java.util.Locale

/** What the system back button does while the Control UI page is showing. */
enum class PageBackAction {
    /** The page opened over another one that is still in the history: the WebView goes back to it. */
    UP_ONE_PAGE,

    /** The page opened over another one but was landed on directly (a notification's deep link):
     *  the app's own front is loaded in its place. */
    OPEN_APP_ROOT,

    /** A page of the app's front — or a page that failed, or none yet: back goes to the screen beneath. */
    LEAVE_PAGE,
}

/**
 * The system back button on the Control UI page. The page's own history is not the user's way
 * back: every tab the user taps adds an entry to it, so 「can the WebView go back」 kept the
 * user inside the page for as many presses as taps, with no way out (2026-12-25). What counts
 * is the page on screen: a conversation or a room that opened over the list goes up one step;
 * anything else — the home page, a tab, the room list, a page that failed — leaves to the
 * screen beneath, whatever lies in the history.
 *
 * The routes are the page's own (`ui/src/app/router.ts`: seven fixed routes one level deep, and
 * `opensAsPage` — a bot's conversation and one room). Pure, so the rule is unit-tested.
 */
object PageBack {
    fun resolve(pageUrl: String, currentUrl: String?, earlierPageUrl: String?): PageBackAction {
        if (!isDetailPage(pageUrl, currentUrl)) {
            return PageBackAction.LEAVE_PAGE
        }
        return if (isAppPage(pageUrl, earlierPageUrl)) {
            PageBackAction.UP_ONE_PAGE
        } else {
            PageBackAction.OPEN_APP_ROOT
        }
    }

    /**
     * Whether [url] is a page of this gateway's app that the user saw. It is what 「up one page」
     * goes to, so it has to be worth going to: the same origin as the app, and neither the blank
     * page every WebView starts on nor the seed page a remote gateway is opened through — those
     * sit in the history before a page landed on directly, and going back to one of them shows
     * a blank screen where the app's front was expected.
     */
    fun isAppPage(pageUrl: String, url: String?): Boolean {
        if (url.isNullOrBlank() || url == "about:blank") {
            return false
        }
        val page = parse(pageUrl) ?: return false
        val current = parse(url) ?: return false
        if (!sameOrigin(page, current)) {
            return false
        }
        return !GatewayLinks.isSeedDocument(pageUrl, url)
    }


    /**
     * Whether [url] is a page of the Control UI that opened over another one: a bot's
     * conversation (`<dir>bot?…`) or one room (`<dir>room?id=…`). The app's front — the home
     * page, inbox, activity, system, settings and the room list — is not; neither is anything
     * else: another site, the seed page, no address at all while the page loads.
     */
    fun isDetailPage(pageUrl: String, url: String?): Boolean {
        if (url.isNullOrBlank()) {
            return false
        }
        val page = parse(pageUrl) ?: return false
        val current = parse(url) ?: return false
        // Another origin is not this gateway's page (it opens in the browser, never here).
        if (!sameOrigin(page, current)) {
            return false
        }
        val dir = appDirOf(page)
        val path = current.path ?: ""
        if (path == "${dir}bot") {
            return true
        }
        if (path == "${dir}room") {
            return queryHas(current.rawQuery, "id")
        }
        return false
    }

    private fun parse(raw: String): URI? = try {
        URI(raw.trim())
    } catch (_: Exception) {
        null
    }

    private fun sameOrigin(a: URI, b: URI): Boolean =
        GatewayLinks.originOf(a.toString()).lowercase(Locale.ROOT) ==
            GatewayLinks.originOf(b.toString()).lowercase(Locale.ROOT)

    /** The directory the app lives in on this gateway: `/`, or `/panel/` when it is served under a base path. */
    private fun appDirOf(page: URI): String {
        val path = page.path ?: "/"
        return if (path.endsWith("/")) path else "$path/"
    }

    /** Whether a raw query carries `name` (`name` alone, or `name=value`). */
    private fun queryHas(rawQuery: String?, name: String): Boolean {
        if (rawQuery.isNullOrEmpty()) {
            return false
        }
        return rawQuery.split('&').any { it == name || it.startsWith("$name=") }
    }
}
