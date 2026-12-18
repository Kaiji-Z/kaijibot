package com.kaiji.launcher

import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log

/**
 * The smoke scripts assert on these lines (tag `KaijiLauncher`, one event per line, `key=value`
 * fields), so the tag and the field names are a contract. Never pass a token, a private key or a
 * URL that carries a token.
 */
object LauncherLog {
    const val TAG = "KaijiLauncher"

    fun event(name: String, vararg fields: Pair<String, Any?>) {
        line(buildString {
            append(name)
            for ((key, value) in fields) {
                append(' ').append(key).append('=').append(value)
            }
        })
    }

    /** An event whose payload is a bare value, such as `LOCAL_ACTION OPEN_KAIJIBOT`. */
    fun action(name: String, value: String) = line("$name $value")

    fun line(text: String) {
        Log.i(TAG, text)
    }

    fun warn(message: String, error: Throwable? = null) {
        Log.w(TAG, message, error)
    }
}

/** Intent extras that only debuggable builds honor (the smoke scripts use them). */
object DebugBuild {
    fun allowed(context: Context): Boolean =
        (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
}
