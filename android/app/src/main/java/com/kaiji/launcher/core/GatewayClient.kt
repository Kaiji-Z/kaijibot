package com.kaiji.launcher.core

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONException
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * One WebSocket connection to a gateway. Treat an instance as single-use: create a
 * new one for every connection attempt (pairing retries, reconnects) so callbacks
 * from an old socket never reach a new attempt. The caller drives it:
 * `connect()` → the server sends `connect.challenge` → this class signs it with the
 * device identity and sends the `connect` frame → [Listener.onConnectResult].
 * Every other frame is delivered as an RPC result or an event.
 */
class GatewayClient(
    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .pingInterval(30, TimeUnit.SECONDS)
        .build(),
) {
    interface Listener {
        fun onConnectResult(result: GatewayFrames.ConnectResult)

        fun onEvent(event: String, payload: JSONObject) = Unit

        fun onRpc(id: String, ok: Boolean, payload: JSONObject?, error: JSONObject?) = Unit

        fun onClosed(code: Int, reason: String) = Unit
    }

    private val nextId = AtomicLong(1)
    private val pending = ConcurrentHashMap<String, (Boolean, JSONObject?, JSONObject?) -> Unit>()
    private var socket: WebSocket? = null
    @Volatile
    var isPaired: Boolean = false
        private set

    fun connect(wsUrl: String, input: ConnectInput, listener: Listener) {
        close()
        val delegate = object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val frame = try {
                    JSONObject(text)
                } catch (_: JSONException) {
                    return
                }
                val nonce = GatewayFrames.challengeNonce(frame)
                if (nonce != null) {
                    val signed = input.copy(nonce = nonce, signedAtMs = System.currentTimeMillis())
                    webSocket.send(GatewayFrames.buildConnectFrame(signed).toString())
                    return
                }
                val connectResult = GatewayFrames.parseConnectResponse(frame)
                if (connectResult != null) {
                    isPaired = connectResult is GatewayFrames.ConnectResult.Ok
                    listener.onConnectResult(connectResult)
                    return
                }
                if (frame.str("type") == "res") {
                    val callback = pending.remove(frame.str("id")) ?: return
                    callback(frame.optBoolean("ok", false), frame.optJSONObject("payload"), frame.optJSONObject("error"))
                    return
                }
                listener.onEvent(frame.str("event") ?: "", frame.optJSONObject("payload") ?: JSONObject())
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                failPending()
                listener.onClosed(code, reason)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                failPending()
                listener.onClosed(-1, t.message ?: "connection failed")
            }
        }
        socket = http.newWebSocket(Request.Builder().url(wsUrl).build(), delegate)
    }

    /** Sends an RPC; false when there is no socket. The callback runs on the OkHttp thread. */
    fun call(
        method: String,
        params: JSONObject = JSONObject(),
        onDone: (Boolean, JSONObject?, JSONObject?) -> Unit = { _, _, _ -> },
    ): Boolean {
        val id = "r${nextId.getAndIncrement()}"
        val target = socket ?: return false
        pending[id] = onDone
        if (!target.send(GatewayFrames.buildRequest(id, method, params).toString())) {
            pending.remove(id)
            return false
        }
        return true
    }

    fun close() {
        isPaired = false
        socket?.close(1000, "bye")
        socket = null
        failPending()
    }

    private fun failPending() {
        val callbacks = pending.values.toList()
        pending.clear()
        callbacks.forEach { it(false, null, null) }
    }
}
