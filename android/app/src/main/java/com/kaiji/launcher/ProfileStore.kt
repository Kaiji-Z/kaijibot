package com.kaiji.launcher

import android.content.Context
import android.content.SharedPreferences
import com.kaiji.launcher.core.GatewayProfile
import com.kaiji.launcher.core.ProfileCodec

/** The paired (or address-only) remote gateways, in `SharedPreferences("kaiji_profiles")`. */
class ProfileStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun all(): List<GatewayProfile> = ProfileCodec.decodeAll(prefs.getString(KEY, null))

    @Synchronized
    fun get(id: String): GatewayProfile? = all().firstOrNull { it.id == id }

    @Synchronized
    fun upsert(profile: GatewayProfile) = save(all().filterNot { it.id == profile.id } + profile)

    @Synchronized
    fun remove(id: String) = save(all().filterNot { it.id == id })

    /** Remember it as the most recently opened gateway (the list and the first screen put it first). */
    @Synchronized
    fun markOpened(id: String) {
        val profile = get(id) ?: return
        upsert(profile.copy(lastOpenedAtMs = System.currentTimeMillis()))
    }

    /** Most recently opened first. */
    fun allByRecency(): List<GatewayProfile> = all().sortedByDescending { it.lastOpenedAtMs }

    private fun save(profiles: List<GatewayProfile>) {
        prefs.edit().putString(KEY, ProfileCodec.encodeAll(profiles)).apply()
    }

    companion object {
        const val PREFS = "kaiji_profiles"
        private const val KEY = "profiles"
    }
}

/** Which gateway's Control UI page is on screen. Notifications are suppressed per gateway, not per session. */
object ForegroundState {
    @Volatile
    var profileId: String? = null
        private set

    fun enter(id: String) {
        profileId = id
    }

    fun leave(id: String) {
        if (profileId == id) {
            profileId = null
        }
    }

    fun isForeground(id: String): Boolean = profileId == id
}
