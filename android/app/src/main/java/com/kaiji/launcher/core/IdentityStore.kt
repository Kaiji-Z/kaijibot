package com.kaiji.launcher.core

import org.json.JSONException
import org.json.JSONObject
import java.util.Base64

/**
 * Supplies the app's single Ed25519 device identity. The native client (pairing, notifications)
 * and the in-app Control UI use the same key, so a gateway that approved the app once sees one device.
 */
interface IdentityStore {
    /** The stored identity, created on first use. The same instance for the lifetime of the store. */
    fun getOrCreate(): DeviceIdentity
}

/** The identity as JSON — the same record the Control UI keeps under `kaijibot-device-identity-v1`. */
object IdentityCodec {
    const val STORAGE_VERSION = 1
    private const val KEY_BYTES = 32
    private const val PROBE = "kaiji-launcher-identity-probe"

    fun toJson(identity: DeviceIdentity, createdAtMs: Long): String = JSONObject()
        .put("version", STORAGE_VERSION)
        .put("deviceId", identity.deviceId)
        .put("publicKey", identity.publicKey)
        .put("privateKey", identity.privateKey)
        .put("createdAtMs", createdAtMs)
        .toString()

    /**
     * Null unless both keys decode to 32 bytes and the pair really belongs together. The id is
     * recomputed from the public key rather than trusted, so a garbled record never signs anything.
     */
    fun fromJson(text: String): DeviceIdentity? {
        val obj = try {
            JSONObject(text)
        } catch (_: JSONException) {
            return null
        }
        val publicKey = decodeKey(obj.str("publicKey")) ?: return null
        val privateKey = decodeKey(obj.str("privateKey")) ?: return null
        val identity = DeviceIdentityCodec.fromParts(publicKey, privateKey)
        val signsConsistently = try {
            DeviceAuth.verify(publicKey, PROBE, DeviceAuth.sign(identity, PROBE))
        } catch (_: IllegalArgumentException) {
            false
        }
        return if (signsConsistently) identity else null
    }

    private fun decodeKey(encoded: String?): String? {
        if (encoded == null) {
            return null
        }
        return try {
            encoded.takeIf { DeviceIdentityCodec.b64urlDecode(it).size == KEY_BYTES }
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

/** Minimal key/value persistence, so the store logic is testable without Android. */
interface KeyValueStore {
    fun get(key: String): String?

    fun put(key: String, value: String)
}

/**
 * Wraps the private key at rest. [seal] may throw when the platform keystore is unusable;
 * [open] returns null when the stored blob cannot be decrypted.
 */
interface SecretSealer {
    fun seal(plain: ByteArray): ByteArray

    fun open(sealed: ByteArray): ByteArray?
}

/**
 * Persists one identity under [key]. The record is sealed when the sealer works; when it does not,
 * the identity is stored unencrypted in app-private storage and [warn] says so once. Onboarding
 * must never block on the keystore.
 */
class StoredIdentityStore(
    private val storage: KeyValueStore,
    private val sealer: SecretSealer,
    private val warn: (String) -> Unit = {},
    private val generator: () -> DeviceIdentity = { DeviceIdentityCodec.generate() },
    private val key: String = RECORD_KEY,
) : IdentityStore {
    @Volatile
    private var cached: DeviceIdentity? = null

    override fun getOrCreate(): DeviceIdentity {
        cached?.let { return it }
        return synchronized(this) {
            cached ?: (readStored() ?: createAndStore()).also { cached = it }
        }
    }

    private fun readStored(): DeviceIdentity? {
        val record = storage.get(key) ?: return null
        val json = when {
            record.startsWith(ENCRYPTED_PREFIX) -> {
                val sealed = try {
                    Base64.getDecoder().decode(record.removePrefix(ENCRYPTED_PREFIX))
                } catch (_: IllegalArgumentException) {
                    return null
                }
                val plain = try {
                    sealer.open(sealed)
                } catch (_: Exception) {
                    null
                }
                if (plain == null) {
                    warn("the stored identity cannot be decrypted; generating a new one (paired gateways need pairing again)")
                    return null
                }
                String(plain, Charsets.UTF_8)
            }

            record.startsWith(PLAIN_PREFIX) -> record.removePrefix(PLAIN_PREFIX)
            else -> return null
        }
        return IdentityCodec.fromJson(json)
    }

    private fun createAndStore(): DeviceIdentity {
        val fresh = generator()
        val json = IdentityCodec.toJson(fresh, System.currentTimeMillis()).toByteArray(Charsets.UTF_8)
        // Any keystore failure (missing provider, invalidated key, hardware fault) degrades to plaintext.
        val sealed = try {
            sealer.seal(json)
        } catch (_: Exception) {
            null
        }
        if (sealed != null) {
            storage.put(key, ENCRYPTED_PREFIX + Base64.getEncoder().encodeToString(sealed))
        } else {
            warn("the Android Keystore is unavailable; the device identity is stored unencrypted in app-private storage")
            storage.put(key, PLAIN_PREFIX + String(json, Charsets.UTF_8))
        }
        return fresh
    }

    companion object {
        const val RECORD_KEY = "identity_v1"
        const val ENCRYPTED_PREFIX = "enc:"
        const val PLAIN_PREFIX = "plain:"
    }
}

/** In-memory storage for tests and for an in-memory identity store. */
class MapKeyValueStore : KeyValueStore {
    val values = LinkedHashMap<String, String>()

    @Synchronized
    override fun get(key: String): String? = values[key]

    @Synchronized
    override fun put(key: String, value: String) {
        values[key] = value
    }
}

/** Never persists: the identity lives as long as the process. */
class InMemoryIdentityStore(
    private var identity: DeviceIdentity? = null,
    private val generator: () -> DeviceIdentity = { DeviceIdentityCodec.generate() },
) : IdentityStore {
    @Synchronized
    override fun getOrCreate(): DeviceIdentity = identity ?: generator().also { identity = it }
}
