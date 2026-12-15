package com.mandonothing.ops.comm.network

import com.mandonothing.ops.checkpointFieldAlerts
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RnsWanHealthTest {
    @Test
    fun backgroundLossAndStableRecoveryCoordinatePttAndStandbyWithoutForegroundPolls() = runTest {
        var standby = false
        val wan = RnsWanHealth { standby = it }
        val manager = RnsNetworkManager()
        manager.evaluate(RnsNetworkInputs(lanRnsAvailable = true, lanRnsPeerCount = 1))
        backgroundScope.launch { wan.online.collect { manager.applySettledWan(it) } }
        fun checkWan(expected: Boolean) {
            runCurrent()
            assertEquals(expected, standby)
            assertEquals(expected, manager.state.value.shouldUseLiveKitPtt)
            assertEquals(if (expected) RnsManagedRoute.WAN_HTTP else RnsManagedRoute.LAN_RNS,
                manager.state.value.selectedRoute)
        }
        wan.networkChanged(this, true)
        checkWan(false)
        wan.report(wan.beginProbe(), true)
        advanceTimeBy(1_499)
        checkWan(false)
        advanceTimeBy(1)
        checkWan(true)

        val previousNetwork = wan.beginProbe()
        wan.networkChanged(this, false)
        checkWan(false)
        wan.networkChanged(this, true)
        wan.report(previousNetwork, true)
        advanceTimeBy(2_000)
        checkWan(false)

        wan.report(wan.beginProbe(), true)
        advanceTimeBy(1_500)
        checkWan(true)
        val staleForeground = wan.beginProbe()
        wan.report(wan.beginProbe(), false)
        wan.report(staleForeground, true)
        advanceTimeBy(2_000)
        checkWan(false)
        wan.report(wan.beginProbe(), true)
        advanceTimeBy(1_000)
        wan.networkChanged(this, false)
        advanceTimeBy(1_000)
        checkWan(false)
    }

    @Test
    fun privateOpsRemainsPollableWithoutValidationOrRegisteredCallback() = runTest {
        var standby = false
        val wan = RnsWanHealth { standby = it }
        // The service also starts in this state if callback registration fails.
        wan.networkChanged(this, false)
        wan.report(wan.beginProbe(), true)
        advanceTimeBy(2_000)
        assertTrue(wan.serverReachable.value)
        assertFalse(wan.online.value)
        assertFalse(standby)

        // Same network gains validation. Do not wait for a second inbox poll.
        wan.validationChanged(true)
        assertTrue(wan.serverReachable.value)
        assertFalse(wan.online.value)
        advanceTimeBy(1_501)
        assertTrue(wan.online.value)
        assertTrue(standby)
        wan.validationChanged(false)
        assertTrue(wan.serverReachable.value)
        assertFalse(wan.online.value)
        assertFalse(standby)

        val stale = wan.beginProbe()
        wan.networkChanged(this, false)
        wan.report(stale, true)
        assertFalse(wan.serverReachable.value)
        wan.report(wan.beginProbe(), true)
        assertTrue(wan.serverReachable.value)
        wan.report(wan.beginProbe(), false)
        assertFalse(wan.serverReachable.value)
        assertFalse(standby)
    }

    @Test
    fun postedAlertsAreCheckpointedEvenWhenTheRemainingInboxFailsOrCancels() {
        for (failure in listOf(IllegalStateException("inbox"), CancellationException())) {
            val ids = linkedSetOf("old")
            var persisted = emptySet<String>()
            val error = runCatching {
                checkpointFieldAlerts(ids, { persisted = it }) {
                    assertTrue(ids.add("posted"))
                    throw failure
                }
            }
            assertEquals(failure, error.exceptionOrNull())
            assertFalse(persisted.toMutableSet().add("posted"))
            assertEquals(ids, persisted)
        }
    }
}
