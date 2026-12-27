package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The system back button on the Control UI page. The page's history is not the user's way back:
 * every tab tapped adds an entry, so 「can the WebView go back」 kept the user inside the page
 * for as many presses as taps. What counts is the page on screen — and the page is asked first
 * whether something lies open on top of it.
 */
class PageBackTest {
    private val page = "https://box.ts.net/"
    private val earlier = "https://box.ts.net/"

    @Test
    fun aConversationOrOneRoomGoesUpOnePageWhenThereIsOne() {
        assertEquals(
            PageBackAction.UP_ONE_PAGE,
            PageBack.resolve(page, "https://box.ts.net/bot?id=main&session=agent%3Amain%3Amain", earlier),
        )
        assertEquals(
            PageBackAction.UP_ONE_PAGE,
            PageBack.resolve(page, "https://box.ts.net/room?id=r1", "https://box.ts.net/"),
        )
        // The room list is a page over the conversation list, the room one over the list.
        assertEquals(
            PageBackAction.UP_ONE_PAGE,
            PageBack.resolve(page, "https://box.ts.net/room", "https://box.ts.net/"),
        )
        assertEquals(
            PageBackAction.UP_ONE_PAGE,
            PageBack.resolve(page, "https://box.ts.net/room?id=r1", "https://box.ts.net/room"),
        )
    }

    @Test
    fun aConversationLandedOnDirectlyOpensTheListInsteadOfLeaving() {
        // A notification's deep link is the first entry of the history: there is nothing to go
        // back to, but the user still expects back to mean 「the list」, not out of the page.
        assertEquals(PageBackAction.OPEN_APP_ROOT, PageBack.resolve(page, "https://box.ts.net/bot?id=main", null))
        assertEquals(PageBackAction.OPEN_APP_ROOT, PageBack.resolve(page, "https://box.ts.net/room?id=r1", null))
        assertEquals(PageBackAction.OPEN_APP_ROOT, PageBack.resolve(page, "https://box.ts.net/system?section=devices", null))
    }

    @Test
    fun everyPageOfTheAppsFrontLeavesWhateverTheHistoryHolds() {
        val fronts = listOf(
            "https://box.ts.net/",
            "https://box.ts.net/?x=1#token=t",
            "https://box.ts.net/inbox",
            "https://box.ts.net/activity",
            "https://box.ts.net/system",
            "https://box.ts.net/settings",
        )
        for (url in fronts) {
            assertEquals(url, PageBackAction.LEAVE_PAGE, PageBack.resolve(page, url, "https://box.ts.net/inbox"))
            assertFalse(url, PageBack.isDetailPage(page, url))
        }
    }

    @Test
    fun aSystemSectionIsAPageOverTheListOfSections() {
        // On the phone the System page lists its sections first and opens one over the list
        // (2026-12-27): the back key left the WebView for the launcher from there, because the
        // section counted as the app's front.
        val section = "https://box.ts.net/system?section=devices"
        assertEquals(PageBackAction.UP_ONE_PAGE, PageBack.resolve(page, section, "https://box.ts.net/system"))
        // The section's page may have opened over another screen (a room's drawer, a conversation's
        // model picker): what lies beneath is still a page the user saw.
        assertEquals(PageBackAction.UP_ONE_PAGE, PageBack.resolve(page, section, "https://box.ts.net/room?id=r1"))
        assertEquals(PageBackAction.OPEN_APP_ROOT, PageBack.resolve(page, section, "about:blank"))
    }

    @Test
    fun theBackKeyClosesWhatThePageHasOpenFirst() {
        // The page answers `true` when it closed something (a sheet, a menu); anything else —
        // `false`, no answer, a page that never loaded — goes on to the address.
        assertTrue(PageBack.pageTookTheBack("true"))
        for (answer in listOf<String?>("false", "null", "", null, "\"true\"")) {
            assertFalse(answer, PageBack.pageTookTheBack(answer))
        }
    }

    @Test
    fun aPageThatFailedOrIsStillLoadingLeaves() {
        // No address yet, or the one that failed: the failure panel has no page of its own.
        assertEquals(PageBackAction.LEAVE_PAGE, PageBack.resolve(page, null, null))
        assertEquals(PageBackAction.LEAVE_PAGE, PageBack.resolve(page, "", null))
        assertEquals(PageBackAction.LEAVE_PAGE, PageBack.resolve(page, "https://127.0.0.1:18797/", null))
    }

    @Test
    fun anotherSiteIsNeverTheAppsPage() {
        assertFalse(PageBack.isDetailPage(page, "https://evil.example/bot?id=main"))
        assertFalse(PageBack.isDetailPage(page, "http://box.ts.net/bot?id=main"))
        assertEquals(
            PageBackAction.LEAVE_PAGE,
            PageBack.resolve(page, "https://evil.example/bot?id=main", "https://box.ts.net/"),
        )
        // An entry of another site before a page is not one to go back to either.
        assertFalse(PageBack.isAppPage(page, "https://evil.example/"))
        assertEquals(
            PageBackAction.OPEN_APP_ROOT,
            PageBack.resolve(page, "https://box.ts.net/bot?id=main", "https://evil.example/"),
        )
    }

    @Test
    fun theSeedPageIsNotAPageTheUserSaw() {
        assertFalse(PageBack.isDetailPage(page, "https://box.ts.net/__launcher_seed__"))
        // A remote gateway opens a page through its seed page: that entry lies in the history
        // before the page, and going back to it would show a blank screen, not the app's front.
        val seeds = listOf(
            "https://box.ts.net/__launcher_seed__",
            "https://box.ts.net/__launcher_seed__/",
            "https://box.ts.net/__launcher_seed__?x=1#token=t",
        )
        for (seed in seeds) {
            assertFalse(seed, PageBack.isAppPage(page, seed))
            assertEquals(PageBackAction.OPEN_APP_ROOT, PageBack.resolve(page, "https://box.ts.net/bot?id=main", seed))
        }
    }

    @Test
    fun theBlankPageAWebViewStartsOnIsNotAPageTheUserSaw() {
        // A fresh WebView's history begins with about:blank: `canGoBack` is true on the very
        // first real page, and going back there showed an empty screen for one press.
        assertFalse(PageBack.isAppPage(page, "about:blank"))
        assertEquals(
            PageBackAction.OPEN_APP_ROOT,
            PageBack.resolve(page, "https://box.ts.net/room?id=r1", "about:blank"),
        )
        // It counts as soon as a real page of the app lies beneath.
        assertTrue(PageBack.isAppPage(page, "https://box.ts.net/inbox"))
        assertTrue(PageBack.isAppPage(page, "https://box.ts.net/bot?id=main"))
    }

    @Test
    fun underABasePathOnlyThatDirectorysPagesCount() {
        val under = "https://box.ts.net/kaijibot/"
        assertTrue(PageBack.isDetailPage(under, "https://box.ts.net/kaijibot/bot?id=main"))
        assertTrue(PageBack.isDetailPage(under, "https://box.ts.net/kaijibot/room?id=r1"))
        assertFalse(PageBack.isDetailPage(under, "https://box.ts.net/bot?id=main"))
        assertFalse(PageBack.isDetailPage(under, "https://box.ts.net/kaijibot/bot/"))
        assertFalse(PageBack.isDetailPage(under, "https://box.ts.net/kaijibot/settings"))
        assertTrue(PageBack.isDetailPage(under, "https://box.ts.net/kaijibot/room"))
        assertTrue(PageBack.isDetailPage(under, "https://box.ts.net/kaijibot/system?section=devices"))
    }

    @Test
    fun theOnPhoneGatewayCountsTheSameWay() {
        val local = "http://127.0.0.1:18789/"
        assertTrue(PageBack.isDetailPage(local, "http://127.0.0.1:18789/bot?session=agent%3Amain%3Amain"))
        assertFalse(PageBack.isDetailPage(local, "http://127.0.0.1:18789/"))
        assertEquals(PageBackAction.UP_ONE_PAGE, PageBack.resolve(local, "http://127.0.0.1:18789/bot", local))
    }
}
