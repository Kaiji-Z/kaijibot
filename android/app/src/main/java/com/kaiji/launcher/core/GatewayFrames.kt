package com.kaiji.launcher.core

import org.json.JSONArray
import org.json.JSONObject

/** What the native client presents in the `auth` object of its connect frame. */
sealed class GatewayAuth {
    /** `gateway.auth.token` (the on-phone gateway prints it into its index page for loopback clients). */
    data class SharedToken(val token: String) : GatewayAuth()

    /** The short-lived token inside a `kaijibot qr` setup code. */
    data class BootstrapToken(val token: String) : GatewayAuth()

    /** Returned by `hello-ok` after pairing; bound to this device identity. */
    data class DeviceToken(val token: String) : GatewayAuth()

    data object None : GatewayAuth()

    /** Value signed into the payload (empty string when there is no token). */
    val signedToken: String
        get() = when (this) {
            is SharedToken -> token
            is BootstrapToken -> token
            is DeviceToken -> token
            None -> ""
        }

    /** Only defined, non-empty fields may be sent: the schema rejects null and unknown keys. */
    fun toJson(): JSONObject = when (this) {
        is SharedToken -> JSONObject().put("token", token)
        is BootstrapToken -> JSONObject().put("bootstrapToken", token)
        is DeviceToken -> JSONObject().put("deviceToken", token)
        None -> JSONObject()
    }
}

data class ConnectInput(
    val identity: DeviceIdentity,
    val auth: GatewayAuth,
    val nonce: String,
    val signedAtMs: Long,
    val displayName: String,
    val appVersion: String,
    val scopes: List<String> = DeviceAuth.OPERATOR_SCOPES,
    /**
     * What the connection claims as its platform and device family. The gateway pins both at the
     * pairing approval and asks for a new approval when a later connection claims anything else,
     * so a native client that shares its identity with the Control UI page must claim what the
     * page claims: its `navigator.platform`, and no device family (blank = field omitted).
     */
    val platform: String = DeviceAuth.PLATFORM,
    val deviceFamily: String = DeviceAuth.DEVICE_FAMILY,
)

/** Frame builders and parsers for the gateway WebSocket protocol (v3), mirroring the reference client. */
object GatewayFrames {
    const val PROTOCOL = 3
    const val CONNECT_REQUEST_ID = "c1"
    const val EVENT_CHALLENGE = "connect.challenge"
    const val EVENT_CHAT = "chat"

    fun buildConnectFrame(input: ConnectInput, requestId: String = CONNECT_REQUEST_ID): JSONObject {
        val payload = DeviceAuth.buildPayloadV3(
            identity = input.identity,
            clientId = DeviceAuth.CLIENT_ID,
            clientMode = DeviceAuth.CLIENT_MODE,
            role = DeviceAuth.ROLE,
            scopes = input.scopes,
            signedAtMs = input.signedAtMs,
            token = input.auth.signedToken.ifEmpty { null },
            nonce = input.nonce,
            platform = input.platform,
            deviceFamily = input.deviceFamily,
        )
        val device = JSONObject()
            .put("id", input.identity.deviceId)
            .put("publicKey", input.identity.publicKey)
            .put("signature", DeviceAuth.sign(input.identity, payload))
            .put("signedAt", input.signedAtMs)
            .put("nonce", input.nonce)
        val client = JSONObject()
            .put("id", DeviceAuth.CLIENT_ID)
            .put("displayName", input.displayName)
            .put("version", input.appVersion)
            .put("platform", input.platform)
        if (input.deviceFamily.isNotBlank()) {
            client.put("deviceFamily", input.deviceFamily)
        }
        client.put("mode", DeviceAuth.CLIENT_MODE)
        val params = JSONObject()
            .put("minProtocol", PROTOCOL)
            .put("maxProtocol", PROTOCOL)
            .put("client", client)
            .put("role", DeviceAuth.ROLE)
            .put("scopes", JSONArray(input.scopes))
            .put("device", device)
            .put("auth", input.auth.toJson())
        return JSONObject()
            .put("type", "req")
            .put("id", requestId)
            .put("method", "connect")
            .put("params", params)
    }

    fun buildRequest(id: String, method: String, params: JSONObject = JSONObject()): JSONObject =
        JSONObject().put("type", "req").put("id", id).put("method", method).put("params", params)

    /** The server's first frame: `{type:"event", event:"connect.challenge", payload:{nonce, ts}}`. */
    fun challengeNonce(frame: JSONObject): String? {
        if (frame.str("type") != "event" || frame.str("event") != EVENT_CHALLENGE) {
            return null
        }
        return frame.optJSONObject("payload")?.str("nonce")
    }

    fun isEvent(frame: JSONObject, event: String): Boolean =
        frame.str("type") == "event" && frame.str("event") == event

    /** Outcome of the `connect` request (the frame whose id is the connect request id). */
    sealed class ConnectResult {
        data class Ok(
            val deviceToken: String?,
            val scopes: List<String>,
            /** The hello's `features.methods` — the capability probe reads `attention.list` from it (T6.1 K1). */
            val helloMethods: List<String> = emptyList(),
        ) : ConnectResult()

        /** Not paired yet: `details.requestId` is what the remote operator must approve. */
        data class PairingRequired(val requestId: String?) : ConnectResult()

        /** Expired, already bound to another device, or issued without `--full-scopes`. */
        data object BootstrapInvalid : ConnectResult()

        data class Refused(val code: String, val detailCode: String?, val message: String) : ConnectResult()
    }

    fun parseConnectResponse(frame: JSONObject): ConnectResult? {
        if (frame.str("type") != "res" || frame.str("id") != CONNECT_REQUEST_ID) {
            return null
        }
        if (frame.optBoolean("ok", false)) {
            val payload = frame.optJSONObject("payload")
            val auth = payload?.optJSONObject("auth")
            return ConnectResult.Ok(
                deviceToken = auth?.str("deviceToken"),
                scopes = auth?.optJSONArray("scopes")?.let(::strings) ?: emptyList(),
                helloMethods = payload?.optJSONObject("features")?.optJSONArray("methods")?.let(::strings)
                    ?: emptyList(),
            )
        }
        val error = frame.optJSONObject("error")
            ?: return ConnectResult.Refused("UNKNOWN", null, "empty error")
        val details = error.optJSONObject("details")
        val detailCode = details?.str("code")
        return when {
            error.str("code") == "NOT_PAIRED" -> ConnectResult.PairingRequired(details?.str("requestId"))
            detailCode == "AUTH_BOOTSTRAP_TOKEN_INVALID" -> ConnectResult.BootstrapInvalid
            else -> ConnectResult.Refused(error.str("code") ?: "UNKNOWN", detailCode, error.str("message") ?: "")
        }
    }

    fun strings(array: JSONArray): List<String> = List(array.length()) { index -> array.optString(index) }
}

/** org.json returns "" for missing keys; this keeps "missing" and "empty" distinguishable. */
internal fun JSONObject.str(key: String): String? =
    if (!has(key) || isNull(key)) null else optString(key).ifEmpty { null }
