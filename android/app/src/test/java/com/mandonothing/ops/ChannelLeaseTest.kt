package com.mandonothing.ops

import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChannelLeaseTest {
    private val target = RadioTarget("driver-01", "HK-01", "direct")

    @Test fun isolatedChannelAndFloor() {
        val key = System.getenv("TOC_LK_OPERATOR")
        org.junit.Assume.assumeTrue(!key.isNullOrBlank())
        runBlocking {
            val client = OpsClient("http://127.0.0.1:8457", requireNotNull(key), true, "HK-01")
            val joined = client.join("hk-exercise", target = target)
            assertEquals("ws://127.0.0.1:17880", joined.url)
            assertTrue(joined.token.isNotBlank())
            // A join token alone cannot authorize publishing without a media participant.
            val press = UUID.randomUUID().toString()
            val unconnected = runCatching {
                client.floor("hk-exercise", joined.id, press, "claim", target = target)
            }.exceptionOrNull()
            assertEquals(409, (unconnected as OpsException).status)
            val rejected = runCatching {
                client.join("hk-exercise", target = RadioTarget("driver-02", "HK-02", "direct"))
            }.exceptionOrNull()
            assertEquals(403, (rejected as OpsException).status)
        }
    }
}
