package com.kaiji.launcher

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import com.kaiji.launcher.core.IdentityStore
import com.kaiji.launcher.core.KeyValueStore
import com.kaiji.launcher.core.SecretSealer
import com.kaiji.launcher.core.StoredIdentityStore
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The app's device identity in `SharedPreferences("kaiji_identity")`. */
object AndroidIdentityStore {
    private const val TAG = "KaijiLauncher"
    private const val PREFS = "kaiji_identity"
    private const val KEY_ALIAS = "kaiji_device_identity"

    @Volatile
    private var instance: IdentityStore? = null

    /** First use touches the keystore; prefer calling it from a background thread. */
    fun get(context: Context): IdentityStore =
        instance
            ?: synchronized(this) {
                instance
                    ?: StoredIdentityStore(
                        storage = PrefsKeyValueStore(
                            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE),
                        ),
                        sealer = KeystoreSealer(KEY_ALIAS),
                        warn = { Log.w(TAG, it) },
                    ).also { instance = it }
            }
}

private class PrefsKeyValueStore(private val prefs: SharedPreferences) : KeyValueStore {
    override fun get(key: String): String? = prefs.getString(key, null)

    // commit(), not apply(): the identity must be on disk before it is first used to pair.
    override fun put(key: String, value: String) {
        prefs.edit().putString(key, value).commit()
    }
}

/**
 * AES-256-GCM with a key that never leaves the Android Keystore. The sealed blob is
 * `iv length (1 byte) | iv | ciphertext + tag`.
 */
private class KeystoreSealer(private val alias: String) : SecretSealer {
    private val transformation = "AES/GCM/NoPadding"
    private val tagBits = 128

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(alias, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(spec)
        }.generateKey()
    }

    override fun seal(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(transformation)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = cipher.iv
        check(iv.size in 1..255) { "unexpected GCM iv length ${iv.size}" }
        return byteArrayOf(iv.size.toByte()) + iv + cipher.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray? {
        if (sealed.isEmpty()) {
            return null
        }
        val ivLength = sealed[0].toInt() and 0xff
        val bodyStart = 1 + ivLength
        if (ivLength == 0 || sealed.size <= bodyStart) {
            return null
        }
        val iv = sealed.copyOfRange(1, bodyStart)
        val cipher = Cipher.getInstance(transformation)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(tagBits, iv))
        return cipher.doFinal(sealed, bodyStart, sealed.size - bodyStart)
    }
}
