package com.kaiji.launcher.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.UUID

/**
 * A remote gateway the phone connects to. One identity (the app's) serves them all.
 * A profile without a device token was saved by address only (the advanced manual entry):
 * the in-app Control UI pairs it, and notifications stay off until it is paired.
 */
data class GatewayProfile(
    val id: String,
    val wsUrl: String,
    val deviceToken: String,
    val scopes: List<String>,
    val pairedAtMs: Long,
    val lastOpenedAtMs: Long,
    val notifyEnabled: Boolean = true,
    val suppressWhenChatAppDelivers: Boolean = true,
) {
    val pageUrl: String = wsUrlToPageUrl(wsUrl)
    val host: String = hostOf(wsUrl)
    val isPaired: Boolean = deviceToken.isNotEmpty()
}

object ProfileCodec {
    fun fromSetupCode(code: SetupCode, deviceToken: String, scopes: List<String>, nowMs: Long): GatewayProfile =
        GatewayProfile(
            id = UUID.randomUUID().toString(),
            wsUrl = code.gatewayWsUrl,
            deviceToken = deviceToken,
            scopes = scopes,
            pairedAtMs = nowMs,
            lastOpenedAtMs = nowMs,
        )

    /** A gateway saved by address only; it becomes paired once the in-app Control UI is approved. */
    fun fromAddress(wsUrl: String, nowMs: Long): GatewayProfile =
        fromSetupCode(SetupCode(gatewayWsUrl = wsUrl, bootstrapToken = ""), deviceToken = "", scopes = emptyList(), nowMs = nowMs)

    fun toJson(profile: GatewayProfile): JSONObject = JSONObject()
        .put("id", profile.id)
        .put("wsUrl", profile.wsUrl)
        .put("deviceToken", profile.deviceToken)
        .put("scopes", JSONArray(profile.scopes))
        .put("pairedAtMs", profile.pairedAtMs)
        .put("lastOpenedAtMs", profile.lastOpenedAtMs)
        .put("notifyEnabled", profile.notifyEnabled)
        .put("suppressWhenChatAppDelivers", profile.suppressWhenChatAppDelivers)

    fun fromJson(obj: JSONObject): GatewayProfile? {
        val wsUrl = obj.str("wsUrl") ?: return null
        return try {
            GatewayProfile(
                id = obj.str("id") ?: UUID.randomUUID().toString(),
                wsUrl = wsUrl,
                // An absent token means "not paired yet", not a corrupt record.
                deviceToken = obj.optString("deviceToken"),
                scopes = obj.optJSONArray("scopes")?.let(GatewayFrames::strings) ?: emptyList(),
                pairedAtMs = obj.optLong("pairedAtMs", 0L),
                lastOpenedAtMs = obj.optLong("lastOpenedAtMs", 0L),
                notifyEnabled = obj.optBoolean("notifyEnabled", true),
                suppressWhenChatAppDelivers = obj.optBoolean("suppressWhenChatAppDelivers", true),
            )
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    fun encodeAll(profiles: List<GatewayProfile>): String =
        JSONArray().also { array -> profiles.forEach { array.put(toJson(it)) } }.toString()

    fun decodeAll(text: String?): List<GatewayProfile> {
        if (text.isNullOrBlank()) {
            return emptyList()
        }
        val array = try {
            JSONArray(text)
        } catch (_: JSONException) {
            return emptyList()
        }
        return List(array.length()) { index -> array.optJSONObject(index) }
            .mapNotNull(::fromJson)
    }
}
