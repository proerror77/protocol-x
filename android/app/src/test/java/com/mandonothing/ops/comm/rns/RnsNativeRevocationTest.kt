package com.mandonothing.ops.comm.rns

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class RnsNativeRevocationTest {
    @Test
    fun restoredLeaseKeepsDeviceAndActorBansWhileNativeNodeGetsOnlyRnsAddresses() {
        val dir = Files.createTempDirectory("rns-revocations-").toFile()
        try {
            val cipher = object : RnsPayloadCipher {
                override fun encrypt(data: ByteArray, context: String) = data
                override fun decrypt(data: ByteArray, context: String) = data
            }
            val store = RnsLocalStore(dir, cipher)
            val device = "aa".repeat(32)
            val destination = "bc".repeat(16)
            store.saveIfacLease(
                RnsIfacLease(
                    "event", "channel", "network", "passphrase", expiresAtMs = Long.MAX_VALUE,
                    revokedDeviceHashes = setOf(device, destination), revokedActors = setOf("actor"),
                ),
            )
            store.saveRuntimeConfig(RnsRuntimeConfig("account", "event", "channel", "title"))
            val runtime = RnsRuntimeCoordinator(store, RnsRuntimeCoordinatorTest.FakeRnsCoreEngine())
            assertTrue(runtime.restoreIfConfigured())
            val hashes = checkNotNull(runtime.currentConfig()).revokedIdentityHashes
            assertEquals(listOf(destination), hashes.mapNotNull(::nativeRevocationHash))
            assertTrue(runtime.isPeerRevoked(device))
            assertTrue(runtime.isPeerRevoked(destination))
            assertTrue(runtime.isPeerRevoked("actor"))
            assertTrue(device in checkNotNull(store.loadRuntimeConfig()).revokedIdentityHashes)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun nativeBoundarySkipsOnlyDeviceDigestsAndRejectsMalformedInput() {
        val address = "Ab".repeat(16)
        assertEquals(address, nativeRevocationHash(" $address "))
        assertNull(nativeRevocationHash("Ab".repeat(32)))
        for (bad in listOf("", "aa".repeat(15), "b".repeat(33), "g".repeat(32), "z".repeat(64))) {
            assertThrows(IllegalArgumentException::class.java) { nativeRevocationHash(bad) }
        }
    }
}
