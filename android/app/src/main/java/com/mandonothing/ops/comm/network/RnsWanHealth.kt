package com.mandonothing.ops.comm.network

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Main-thread observations shared by the foreground workspace and background inbox. */
internal class RnsWanHealth(
    private val standby: (Boolean) -> Unit,
) {
    private val status = MutableStateFlow(false)
    val online = status.asStateFlow()
    private var monitor: CoroutineScope? = null
    private var validated = false
    private var promotion: Job? = null
    private var sequence = 0L
    private var lastApplied = 0L

    fun beginProbe(): Long = ++sequence

    fun networkChanged(scope: CoroutineScope?, valid: Boolean) {
        monitor = scope
        validated = valid
        // A response from the previous network must never restore its route.
        lastApplied = ++sequence
        disconnect()
    }

    fun report(probe: Long, reachable: Boolean) {
        if (probe <= lastApplied) return
        lastApplied = probe
        val scope = monitor
        if (!reachable || (scope != null && !validated)) {
            disconnect()
            return
        }
        if (status.value || promotion != null) return
        if (scope == null) {
            // No RNS service is watching connectivity or powering radios.
            status.value = true
            return
        }
        promotion = scope.launch {
            // Do not depend on the next HTTP poll or peer telemetry to finish promotion.
            delay(RnsFailoverPolicy().promoteHoldDownMs)
            promotion = null
            status.value = true
            standby(true)
        }
    }

    private fun disconnect() {
        promotion?.cancel()
        promotion = null
        status.value = false
        standby(false)
    }
}
