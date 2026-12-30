package com.kaiji.launcher.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.annotation.SuppressLint
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.kaiji.launcher.AndroidIdentityStore
import com.kaiji.launcher.BuildConfig
import com.kaiji.launcher.ForegroundState
import com.kaiji.launcher.GatewayActivity
import com.kaiji.launcher.LauncherLog
import com.kaiji.launcher.LocalProbe
import com.kaiji.launcher.ProfileStore
import com.kaiji.launcher.R
import com.kaiji.launcher.WebViewPlatform
import com.kaiji.launcher.core.AssistantMessage
import com.kaiji.launcher.core.AttentionEvents
import com.kaiji.launcher.core.AttentionItemView
import com.kaiji.launcher.core.CatchUp
import com.kaiji.launcher.core.ChatEvents
import com.kaiji.launcher.core.ClientMetadata
import com.kaiji.launcher.core.ConnectInput
import com.kaiji.launcher.core.DeviceIdentity
import com.kaiji.launcher.core.GatewayAuth
import com.kaiji.launcher.core.GatewayClient
import com.kaiji.launcher.core.GatewayFrames
import com.kaiji.launcher.core.GatewayLinks
import com.kaiji.launcher.core.NotifyContext
import com.kaiji.launcher.core.NotifyDecision
import com.kaiji.launcher.core.NotifyPolicy
import com.kaiji.launcher.core.NotifyState
import com.kaiji.launcher.core.NotifyStateCodec
import com.kaiji.launcher.core.SeenMessages
import com.kaiji.launcher.core.pageUrlToWsUrl
import com.kaiji.launcher.core.str
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.min

/**
 * Follows the most recently opened gateway (the on-phone one or a paired remote one) with one
 * WebSocket, turns assistant messages into system notifications while that gateway's page is not
 * on screen, and replays what arrived during a disconnect.
 *
 * Threading: every piece of state below is touched on the main thread only. Gateway callbacks
 * arrive on OkHttp threads and are forwarded with `mainHandler.post`, tagged with the client they
 * belong to so a late callback from a replaced connection is dropped. Blocking work (identity,
 * token scrape, catch-up RPCs) runs on [executor].
 */
class NotificationService : Service() {

    private data class Target(
        val profileId: String,
        val pageUrl: String,
        val wsUrl: String,
        val auth: GatewayAuth,
        val label: String,
        val notifyEnabled: Boolean,
        val suppressWhenChatAppDelivers: Boolean,
    )

    companion object {
        const val CHANNEL_MESSAGES = "kaiji_messages"
        const val CHANNEL_SERVICE = "kaiji_service"
        const val EXTRA_PROFILE_ID = "profileId"
        const val EXTRA_LOCAL_URL = "localUrl"
        const val ACTION_STOP = "com.kaiji.launcher.action.STOP_NOTIFICATION_SERVICE"

        /**
         * T6.1 K1/K4: the reply-notification skip when the same run already produced a
         * 完成/转交结果 attention notification (`NOTIFY_SKIP reason=attention`).
         */
        const val SKIP_REASON_ATTENTION = "attention"
        private const val SERVICE_NOTIFICATION_ID = 1
        private const val STATE_PREFS = "kaiji_notify"
        private const val LAST_PROFILE_KEY = "lastProfileId"
        private const val RECONNECT_MIN_MS = 3_000L
        private const val RECONNECT_MAX_MS = 60_000L
        private const val HEALTH_WAIT_MS = 5_000L
        private const val NOTIFICATION_TEXT_LIMIT = 300
        private const val NOTIFICATION_TEXT_LOG_LIMIT = 40
        private const val ATTENTION_RUN_LIMIT = 64

        private val postedIds = ConcurrentHashMap<String, MutableSet<Int>>()

        /** Starts (or retargets) the service so it follows [profileId]. Call it while the app is in the foreground. */
        fun follow(context: Context, profileId: String, localPageUrl: String? = null) {
            val intent = Intent(context, NotificationService::class.java).putExtra(EXTRA_PROFILE_ID, profileId)
            if (localPageUrl != null) {
                intent.putExtra(EXTRA_LOCAL_URL, localPageUrl)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        /** The user is looking at this gateway's page: clear its message notifications. */
        fun cancelMessages(context: Context, profileId: String) {
            val ids = postedIds.remove(profileId) ?: return
            val manager = NotificationManagerCompat.from(context)
            ids.forEach { manager.cancel(it) }
        }

        /** 3 s, 6 s, 12 s … capped at 60 s. */
        fun reconnectDelayMs(attempt: Int): Long {
            var delay = RECONNECT_MIN_MS
            repeat(attempt.coerceIn(0, 6)) { delay *= 2 }
            return min(delay, RECONNECT_MAX_MS)
        }

        fun skipReason(decision: NotifyDecision): String =
            when (decision) {
                NotifyDecision.SKIP_APP_IN_FOREGROUND -> "APP_IN_FOREGROUND"
                NotifyDecision.SKIP_ALREADY_SEEN -> "ALREADY_SEEN"
                NotifyDecision.SKIP_DISABLED -> "DISABLED"
                NotifyDecision.SKIP_CHAT_APP_ALREADY_DELIVERED -> "CHAT_APP_DELIVERED"
                NotifyDecision.NOTIFY -> "NONE"
            }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor()
    private val lastChannelBySession = ConcurrentHashMap<String, String>()
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private var target: Target? = null
    private var client: GatewayClient? = null
    private var identity: DeviceIdentity? = null
    private var notifyState = NotifyState()
    private var seen = SeenMessages()
    private var reconnectAttempt = 0
    private var awaitingHealth = false
    private var stopRetrying = false
    private var connecting = false

    /** T6.1 K1: the connected gateway advertises `attention.list` in its hello. */
    private var attentionCapable = false

    /** Runs whose 完成/转交结果 already went out as an attention notification; reply notifications
     * for these runIds are skipped (K1). Bounded, main-thread only. */
    private val attentionRunIds = object : LinkedHashMap<String, Boolean>(ATTENTION_RUN_LIMIT, 0.75f, false) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?): Boolean =
            size > ATTENTION_RUN_LIMIT
    }
    private val reconnectRunnable = Runnable { connect() }
    private val healthTimeoutRunnable = Runnable {
        // No `health` within 5 s: replay anyway, without a server clock.
        awaitingHealth = false
        runCatchUp(null)
    }

    override fun onCreate() {
        super.onCreate()
        ensureChannels()
        startInForeground()
        registerNetworkCallback()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val explicit = intent?.getStringExtra(EXTRA_PROFILE_ID)
        // START_STICKY restarts us with a null intent after the process died: resume the last gateway.
        val profileId = explicit
            ?: target?.profileId
            ?: getSharedPreferences(STATE_PREFS, MODE_PRIVATE).getString(LAST_PROFILE_KEY, null)
        if (profileId != null) {
            retarget(profileId, intent?.getStringExtra(EXTRA_LOCAL_URL))
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        networkCallback?.let { callback ->
            try {
                getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback)
            } catch (_: Exception) {
            }
        }
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(healthTimeoutRunnable)
        client?.close()
        client = null
        super.onDestroy()
    }

    private fun startInForeground() {
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.service_notification_title))
            .setContentText(getString(R.string.service_notification_text))
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(
                0,
                getString(R.string.service_notification_stop),
                PendingIntent.getService(
                    this,
                    0,
                    Intent(this, NotificationService::class.java).setAction(ACTION_STOP),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceCompat.startForeground(
                this,
                SERVICE_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(SERVICE_NOTIFICATION_ID, notification)
        }
    }

    private fun ensureChannels() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_SERVICE, getString(R.string.channel_service), NotificationManager.IMPORTANCE_LOW),
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_MESSAGES, getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH),
        )
    }

    private fun registerNetworkCallback() {
        val connectivity = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                mainHandler.post {
                    // The network came back (airplane mode off): do not wait out the backoff.
                    if (client == null && target != null && !stopRetrying) {
                        mainHandler.removeCallbacks(reconnectRunnable)
                        connect()
                    }
                }
            }
        }
        try {
            connectivity.registerDefaultNetworkCallback(callback)
            networkCallback = callback
        } catch (e: Exception) {
            Log.w(LauncherLog.TAG, "network callback unavailable", e)
        }
    }

    private fun retarget(profileId: String, localPageUrl: String?) {
        val next = resolveTarget(profileId, localPageUrl) ?: return
        getSharedPreferences(STATE_PREFS, MODE_PRIVATE).edit().putString(LAST_PROFILE_KEY, profileId).apply()
        if (target?.profileId == next.profileId && client != null) {
            return
        }
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(healthTimeoutRunnable)
        client?.close()
        client = null
        target = next
        notifyState = NotifyStateCodec.fromJson(
            getSharedPreferences(STATE_PREFS, MODE_PRIVATE).getString("state.${next.profileId}", null),
        )
        seen = NotifyStateCodec.seenOf(notifyState)
        reconnectAttempt = 0
        stopRetrying = false
        connect()
    }

    private fun resolveTarget(profileId: String, localPageUrl: String?): Target? {
        if (profileId == GatewayLinks.LOCAL_PROFILE_ID) {
            val pageUrl = localPageUrl?.let { LocalProbe.debugPageUrl(it) } ?: GatewayLinks.LOCAL_PAGE_URL
            return Target(
                profileId = profileId,
                pageUrl = pageUrl,
                wsUrl = pageUrlToWsUrl(pageUrl),
                // The on-phone shared token is read from the index page right before connecting.
                auth = GatewayAuth.None,
                label = getString(R.string.gateway_label_local),
                notifyEnabled = true,
                suppressWhenChatAppDelivers = true,
            )
        }
        val profile = ProfileStore(this).get(profileId) ?: return null
        if (!profile.isPaired) {
            Log.i(LauncherLog.TAG, "gateway ${profile.host} is not paired; notifications stay off")
            return null
        }
        return Target(
            profileId = profileId,
            pageUrl = profile.pageUrl,
            wsUrl = profile.wsUrl,
            auth = GatewayAuth.DeviceToken(profile.deviceToken),
            label = profile.host,
            notifyEnabled = profile.notifyEnabled,
            suppressWhenChatAppDelivers = profile.suppressWhenChatAppDelivers,
        )
    }

    /** One connection attempt. The identity, and the on-phone shared token, are fetched off the main thread. */
    private fun connect() {
        val currentTarget = target ?: return
        if (connecting || stopRetrying) {
            return
        }
        connecting = true
        val knownIdentity = identity
        executor.execute {
            val deviceIdentity = knownIdentity ?: try {
                AndroidIdentityStore.get(this@NotificationService).getOrCreate()
            } catch (e: Exception) {
                Log.w(LauncherLog.TAG, "device identity unavailable", e)
                mainHandler.post {
                    connecting = false
                    scheduleReconnect()
                }
                return@execute
            }
            val auth = if (currentTarget.auth === GatewayAuth.None) {
                when (val token = LocalProbe.sharedTokenOf(currentTarget.pageUrl)) {
                    null -> GatewayAuth.None
                    else -> GatewayAuth.SharedToken(token)
                }
            } else {
                currentTarget.auth
            }
            mainHandler.post {
                connecting = false
                identity = deviceIdentity
                if (target?.profileId != currentTarget.profileId || stopRetrying) {
                    return@post
                }
                // A paired profile's metadata is pinned, so this connection claims what its page claims.
                WebViewPlatform.read(this@NotificationService) { platform ->
                    if (target?.profileId == currentTarget.profileId && !stopRetrying) {
                        client?.close()
                        val fresh = GatewayClient()
                        client = fresh
                        fresh.connect(
                            currentTarget.wsUrl,
                            ConnectInput(
                                identity = deviceIdentity,
                                auth = auth,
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
                }
            }
        }
    }

    /** Callbacks are tagged with their connection, so a late callback from a replaced one is dropped. */
    private fun listenerFor(source: GatewayClient) = object : GatewayClient.Listener {
        override fun onConnectResult(result: GatewayFrames.ConnectResult) {
            mainHandler.post { if (isCurrent(source)) onConnected(result) }
        }

        override fun onEvent(event: String, payload: JSONObject) {
            if (event == "health") {
                mainHandler.post { if (isCurrent(source)) onHealth(payload) }
            } else if (event == "chat") {
                mainHandler.post { if (isCurrent(source)) onLiveChat(payload) }
            } else if (event == "attention.changed") {
                mainHandler.post { if (isCurrent(source)) onAttentionChanged(payload) }
            }
        }

        override fun onRpc(id: String, ok: Boolean, payload: JSONObject?, error: JSONObject?) = Unit

        override fun onClosed(code: Int, reason: String) {
            mainHandler.post {
                if (!isCurrent(source)) {
                    return@post
                }
                LauncherLog.line("WS_DOWN")
                client = null
                scheduleReconnect()
            }
        }
    }

    private fun isCurrent(source: GatewayClient): Boolean = source === client

    private fun onConnected(result: GatewayFrames.ConnectResult) {
        when (result) {
            is GatewayFrames.ConnectResult.Ok -> {
                reconnectAttempt = 0
                // T6.1 K1 capability probe: an older gateway without `attention.list` in its hello
                // keeps the baseline behavior (no attention notifications, no skips).
                attentionCapable = AttentionEvents.gatewayNotifiesAttention(result.helloMethods)
                LauncherLog.event(
                    "NATIVE_HELLO",
                    "deviceId" to (identity?.deviceId ?: "").take(12),
                    "scopes" to result.scopes.size,
                )
                // The gateway sends `health` right after hello-ok; its `ts` is the server clock for the catch-up.
                awaitingHealth = true
                mainHandler.removeCallbacks(healthTimeoutRunnable)
                mainHandler.postDelayed(healthTimeoutRunnable, HEALTH_WAIT_MS)
            }

            else -> {
                // A revoked token or a refused handshake never heals by retrying; opening the page again restarts us.
                stopRetrying = true
                client = null
                Log.w(LauncherLog.TAG, "gateway refused the notification connection: $result")
            }
        }
    }

    private fun scheduleReconnect() {
        val delay = reconnectDelayMs(reconnectAttempt)
        reconnectAttempt += 1
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.postDelayed(reconnectRunnable, delay)
    }

    /** Only the first `health` after hello triggers a replay: its `ts` is the server clock. */
    private fun onHealth(payload: JSONObject) {
        if (!awaitingHealth) {
            return
        }
        awaitingHealth = false
        mainHandler.removeCallbacks(healthTimeoutRunnable)
        runCatchUp(payload.optLong("ts"))
    }

    private fun onLiveChat(payload: JSONObject) {
        val current = target ?: return
        val message = ChatEvents.fromChatEvent(payload) ?: return
        val decision = NotifyPolicy.decideLive(message, notifyContext(current, message.sessionKey))
        CatchUp.markLive(message, seen)
        if (decision === NotifyDecision.NOTIFY) {
            postMessageNotification(current, message)
            persistStateAsync(current.profileId)
        } else {
            LauncherLog.event("NOTIFY_SKIP", "reason" to skipReason(decision))
        }
    }

    /** T6.1 K1/K3: `attention.changed` → notify a new 必须处理/提醒 item or withdraw a settled one.
     * Without the capability (older gateway) the events never arrive on the wire anyway. */
    private fun onAttentionChanged(payload: JSONObject) {
        val current = target ?: return
        if (!attentionCapable) {
            return
        }
        AttentionEvents.withdrawnItemId(payload)?.let { itemId ->
            withdrawAttentionNotification(itemId)
            return
        }
        val item = AttentionEvents.addedItem(payload) ?: return
        rememberAttentionRun(item.runId)
        if (!seen.add(AttentionEvents.seenKey(item.id))) {
            return
        }
        val decision = NotifyPolicy.decideAttention(item, notifyContext(current, ""))
        if (decision === NotifyDecision.NOTIFY) {
            postAttentionNotification(current, item)
            persistStateAsync(current.profileId)
        } else {
            LauncherLog.event("NOTIFY_SKIP", "reason" to skipReason(decision))
        }
    }

    private fun rememberAttentionRun(runId: String?) {
        if (runId != null) {
            attentionRunIds[runId] = true
        }
    }

    private fun runHasAttentionNotice(runId: String?): Boolean =
        runId != null && attentionRunIds.containsKey(runId)

    /** K3: the item was acknowledged / resolved / removed — its notification goes away. */
    private fun withdrawAttentionNotification(itemId: String) {
        val requestId = AttentionEvents.notificationId(itemId)
        NotificationManagerCompat.from(this).cancel(requestId)
        postedIds[target?.profileId]?.remove(requestId)
        LauncherLog.event("NOTIFY_WITHDRAW", "attention" to itemId)
    }

    /** K1/K4: a new 必须处理/提醒 item; deep links straight to it (`attention=<id>` in the fragment). */
    private fun postAttentionNotification(current: Target, item: AttentionItemView) {
        LauncherLog.event("NOTIFY", "attention" to item.id, "kind" to item.kind)
        val manager = NotificationManagerCompat.from(this)
        if (!manager.areNotificationsEnabled()) {
            LauncherLog.event("NOTIFY_SKIP", "reason" to "DISABLED")
            return
        }
        val text = item.text.take(NOTIFICATION_TEXT_LIMIT)
        val requestId = AttentionEvents.notificationId(item.id)
        val open = PendingIntent.getActivity(
            this,
            requestId,
            GatewayActivity.intent(
                this,
                current.profileId,
                null,
                localPageUrl = GatewayLinks.notificationLocalPageUrl(current.profileId, current.pageUrl),
                attentionId = item.id,
            ),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        // N5: a locked screen shows only 「KaijiBot 需要你」 — the command, the question or
        // the error stay off it; unlocked, the notification reads as before. The tap is the same.
        val public = AttentionEvents.lockScreenVersion(item)
        val publicNotification = NotificationCompat.Builder(this, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(public.title)
            .setContentText(public.text)
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        val notification = NotificationCompat.Builder(this, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("KaijiBot · ${current.label}")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setGroup(current.profileId)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicNotification)
            .build()
        try {
            manager.notify(requestId, notification)
            postedIds.getOrPut(current.profileId) { ConcurrentHashMap.newKeySet() }.add(requestId)
        } catch (e: SecurityException) {
            Log.w(LauncherLog.TAG, "notification permission missing", e)
        }
    }

    private fun notifyContext(current: Target, sessionKey: String) = NotifyContext(
        appInForegroundForThisGateway = ForegroundState.isForeground(current.profileId),
        notifyEnabled = current.notifyEnabled,
        suppressWhenChatAppDelivers = current.suppressWhenChatAppDelivers,
        lastChannel = lastChannelBySession[sessionKey],
        seen = seen,
    )

    /** Replays what arrived while disconnected: `sessions.list`, then each session's last `chat.history`. */
    private fun runCatchUp(nowTs: Long?) {
        val currentTarget = target ?: return
        val currentClient = client ?: return
        executor.execute {
            val sessions = rpc(currentClient, "sessions.list", JSONObject().put("limit", 50))
                ?.optJSONArray("sessions")
                ?: JSONArray()
            var count = 0
            var latest: Long? = null
            for (index in 0 until sessions.length()) {
                val row = sessions.optJSONObject(index) ?: continue
                val sessionKey = row.str("key") ?: row.str("sessionKey") ?: continue
                ChatEvents.lastChannelOf(row)?.let { lastChannelBySession[sessionKey] = it }
                val history = rpc(
                    currentClient,
                    "chat.history",
                    JSONObject().put("sessionKey", sessionKey).put("limit", 20),
                )?.optJSONArray("messages")
                    ?: continue
                val messages = (0 until history.length()).mapNotNull { messageIndex ->
                    history.optJSONObject(messageIndex)?.let { ChatEvents.fromHistoryMessage(sessionKey, it) }
                }
                mainHandler.post {
                    val outcome = CatchUp.forSession(messages, notifyState.baselineMs, notifyContext(currentTarget, sessionKey))
                    outcome.latestMessageMs?.let { latest = maxOf(latest ?: 0L, it) }
                    outcome.notified.forEach { message ->
                        count += 1
                        postMessageNotification(currentTarget, message)
                    }
                }
            }
            mainHandler.post {
                notifyState = notifyState.copy(baselineMs = CatchUp.nextBaseline(notifyState.baselineMs, nowTs, latest))
                persistStateAsync(currentTarget.profileId)
                LauncherLog.event("CATCHUP", "count" to count)
            }
        }
    }

    private fun persistStateAsync(profileId: String) {
        val snapshot = NotifyState(notifyState.baselineMs, seen.snapshot())
        executor.execute {
            getSharedPreferences(STATE_PREFS, MODE_PRIVATE)
                .edit()
                .putString("state.$profileId", NotifyStateCodec.toJson(snapshot))
                .apply()
        }
    }

    @SuppressLint("MissingPermission")
    private fun postMessageNotification(current: Target, message: AssistantMessage) {
        // T6.1 K1: a run whose 完成/转交结果 already arrived as an attention notification does not
        // notify a second time as a reply.
        if (runHasAttentionNotice(message.runId)) {
            LauncherLog.event("NOTIFY_SKIP", "reason" to SKIP_REASON_ATTENTION)
            return
        }
        LauncherLog.event(
            "NOTIFY",
            "session" to message.sessionKey,
            "text" to message.text.take(NOTIFICATION_TEXT_LOG_LIMIT).replace('\n', ' '),
        )
        val manager = NotificationManagerCompat.from(this)
        if (!manager.areNotificationsEnabled()) {
            LauncherLog.event("NOTIFY_SKIP", "reason" to "DISABLED")
            return
        }
        val text = message.text.take(NOTIFICATION_TEXT_LIMIT)
        val requestId = message.key.hashCode()
        val open = PendingIntent.getActivity(
            this,
            requestId,
            GatewayActivity.intent(
                this,
                current.profileId,
                message.sessionKey,
                localPageUrl = GatewayLinks.notificationLocalPageUrl(current.profileId, current.pageUrl),
            ),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("KaijiBot · ${current.label}")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setGroup(current.profileId)
            .build()
        try {
            manager.notify(requestId, notification)
            postedIds.getOrPut(current.profileId) { ConcurrentHashMap.newKeySet() }.add(requestId)
        } catch (e: SecurityException) {
            Log.w(LauncherLog.TAG, "notification permission missing", e)
        }
    }

    /** A blocking RPC for the catch-up: run it on the executor, never on the main thread. */
    private fun rpc(client: GatewayClient, method: String, params: JSONObject): JSONObject? {
        val latch = CountDownLatch(1)
        var result: JSONObject? = null
        val sent = client.call(method, params) { ok, payload, _ ->
            result = if (ok) payload else null
            latch.countDown()
        }
        if (!sent) {
            return null
        }
        latch.await(15, TimeUnit.SECONDS)
        return result
    }
}
