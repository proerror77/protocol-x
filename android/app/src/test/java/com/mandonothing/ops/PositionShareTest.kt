package com.mandonothing.ops

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.util.UUID

class PositionShareTest {
    private val now = Instant.parse("2026-12-14T03:12:31.123Z")
    private val nanos = 91_000_000_000L
    private val fix = PositionFix(22.31, 114.03, 7f, now.toEpochMilli(), nanos, false)

    @Test fun acceptsOnlyRecentAccurateNonMockRegionalFixes() {
        val ms = now.toEpochMilli()
        assertTrue(fix.copy(accuracy = 100f).valid(ms + 30_000, nanos + 30_000_000_000L))
        for (invalid in listOf(
            fix.copy(mock = true), fix.copy(accuracy = Float.NaN), fix.copy(accuracy = 0f),
            fix.copy(accuracy = 100.1f), fix.copy(latitude = Double.NaN), fix.copy(longitude = 115.0),
            fix.copy(observedMillis = ms - 30_001), fix.copy(observedMillis = ms + 1),
            fix.copy(elapsedNanos = nanos - 30_000_000_001), fix.copy(elapsedNanos = nanos + 1),
        )) assertFalse(invalid.valid(ms, nanos))
        assertThrows(IllegalStateException::class.java) { fix.confirmedBody(ms + 30_001, nanos) }
    }

    @Test fun confirmationCarriesOnlyThisFixAndFreshRequestId() {
        val body = fix.confirmedBody(now.toEpochMilli(), nanos)
        assertEquals(setOf("latitude", "longitude", "accuracyMeters", "observedAt", "requestId", "confirmed"),
            body.keys().asSequence().toSet())
        assertTrue(body.getBoolean("confirmed"))
        assertEquals(now.toString(), body.getString("observedAt"))
        assertEquals(4, UUID.fromString(body.getString("requestId")).version())
        assertEquals(7.0, body.getDouble("accuracyMeters"), 0.0)
    }

    @Test fun verifiesStatusAndExactExpiryIncludingUtcOffsets() {
        val reply = JSONObject().put("status","confirmed").put("staleAt","2026-12-14T03:14:31.123000+00:00")
        fix.verify(reply, now.plusSeconds(1))
        assertThrows(IllegalStateException::class.java) { fix.verify(reply, now.plusSeconds(120)) }
        assertThrows(IllegalStateException::class.java) { fix.verify(reply.put("status", "queued"), now) }
        assertThrows(IllegalStateException::class.java) {
            fix.verify(reply.put("status","confirmed").put("staleAt",now.plusSeconds(125).toString()), now)
        }
    }

    @Test fun retiredHostIsNeverReusedOrRewrittenForOldSessions() {
        assertThrows(IllegalArgumentException::class.java) {
            OpsClient("https://47.238.64.250:9443", "pxd-synthetic", false, "")
        }
        val saved = "https://example.org:9443"
        assertEquals(saved, OpsClient(saved, "pxd-synthetic", false, "").origin)
    }
}
