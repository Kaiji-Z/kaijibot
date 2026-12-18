package com.kaiji.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class IdentityStoreTest {

    private class FakeSealer : SecretSealer {
        var available = true

        override fun seal(plain: ByteArray): ByteArray {
            check(available) { "keystore unavailable" }
            return byteArrayOf(0x5e) + plain
        }

        override fun open(sealed: ByteArray): ByteArray? =
            if (available && sealed.firstOrNull() == 0x5e.toByte()) sealed.copyOfRange(1, sealed.size) else null
    }

    private val warnings = mutableListOf<String>()
    private val storage = MapKeyValueStore()

    private fun newStore(sealer: SecretSealer = FakeSealer()): StoredIdentityStore =
        StoredIdentityStore(storage, sealer, warn = { warnings += it })

    @Test
    fun firstUseGeneratesAConsistentIdentity() {
        val identity = newStore().getOrCreate()

        assertEquals(DeviceIdentityCodec.deviceIdFor(identity.publicKey), identity.deviceId)
        assertTrue(DeviceAuth.verify(identity.publicKey, "probe", DeviceAuth.sign(identity, "probe")))
    }

    @Test
    fun aSecondStoreOverTheSameStorageReadsTheSameDeviceId() {
        val first = newStore().getOrCreate()
        val second = newStore().getOrCreate()

        assertEquals(first, second)
        assertEquals(1, storage.values.size)
    }

    @Test
    fun theRecordIsSealedSoThePrivateKeyIsNotReadableAtRest() {
        val identity = newStore().getOrCreate()
        val record = storage.values.getValue(StoredIdentityStore.RECORD_KEY)

        assertTrue(record.startsWith(StoredIdentityStore.ENCRYPTED_PREFIX))
        assertFalse(record.contains(identity.privateKey))
    }

    @Test
    fun anUnavailableKeystoreFallsBackToPlaintextAndWarns() {
        val sealer = FakeSealer().apply { available = false }
        val identity = newStore(sealer).getOrCreate()
        val record = storage.values.getValue(StoredIdentityStore.RECORD_KEY)

        assertTrue(record.startsWith(StoredIdentityStore.PLAIN_PREFIX))
        assertEquals(1, warnings.size)
        // Still readable without the keystore.
        assertEquals(identity, newStore(sealer).getOrCreate())
    }

    @Test
    fun aGarbledRecordIsReplacedByAFreshIdentity() {
        val original = newStore().getOrCreate()
        storage.values[StoredIdentityStore.RECORD_KEY] = StoredIdentityStore.PLAIN_PREFIX + "{not json"
        warnings.clear()

        val replacement = newStore().getOrCreate()

        assertNotEquals(original.deviceId, replacement.deviceId)
        assertTrue(warnings.isEmpty())
    }

    @Test
    fun anIdentityWhoseKeysDoNotMatchIsRejected() {
        val original = newStore().getOrCreate()
        val other = DeviceIdentityCodec.generate()
        val mismatched = IdentityCodec.toJson(
            DeviceIdentityCodec.fromParts(original.publicKey, other.privateKey),
            1L,
        )

        assertNull(IdentityCodec.fromJson(mismatched))
        assertNull(IdentityCodec.fromJson("""{"publicKey":"short"}"""))
        assertNull(IdentityCodec.fromJson("not json at all"))
    }

    @Test
    fun anInMemoryStoreHandsOutTheSameIdentity() {
        val store = InMemoryIdentityStore()

        assertEquals(store.getOrCreate(), store.getOrCreate())
    }
}
