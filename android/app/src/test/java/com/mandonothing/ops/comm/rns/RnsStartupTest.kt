package com.mandonothing.ops.comm.rns

import com.mandonothing.ops.NearbyConfig
import com.mandonothing.ops.comm.CommScope
import com.mandonothing.ops.comm.scopedRnsStartup
import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
import java.nio.file.Files

class RnsStartupTest {
    private val config = RnsRuntimeConfig("account", "event", "channel", "title")
    private val cipher = object : RnsPayloadCipher {
        override fun encrypt(data: ByteArray, context: String) = data
        override fun decrypt(data: ByteArray, context: String) = data
    }

    private fun withRuntime(
        engine: RnsCoreEngine = RnsRuntimeCoordinatorTest.FakeRnsCoreEngine(),
        block: (RnsRuntimeCoordinator) -> Unit,
    ) {
        val dir = Files.createTempDirectory("rns-startup-").toFile()
        try {
            block(RnsRuntimeCoordinator(RnsLocalStore(dir, cipher), engine))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun staleRadioReadinessIsHiddenWhenChannelCredentialsAreAbsentExpiredOrReplaced() {
        val scope = CommScope("event", "channel", "title", accountKey = "account")
        val config = NearbyConfig(
            scope.nearbyScopeKey, "account", "event", "channel", "title", "secret",
            Long.MAX_VALUE, "authority", "certificate", false,
        )
        val ready = RnsStartup(RnsStage.READY)
        assertEquals(ready, scopedRnsStartup(scope, config, config, ready))
        for (credential in listOf(null, config.copy(expires = 0L), config.copy(secret = "rotated"))) {
            assertEquals(RnsStage.CONFIG, scopedRnsStartup(scope, credential, config, ready).stage)
        }
        assertEquals(RnsStage.CONFIG, scopedRnsStartup(scope.copy(channelId = "other"), config, config, ready).stage)
    }

    @Test
    fun missingConfigAndUnavailableNativeAreDistinctAndSkipRadios() {
        withRuntime(RnsRuntimeCoordinatorTest.FakeRnsCoreEngine(isAvailable = false)) { coordinator ->
            val states = mutableListOf<RnsStartup>()
            initializeRns(coordinator, { null }, { error("unexpected radio start") }, states::add)
            assertEquals(RnsStartup(RnsStage.CONFIG, "缺少运行配置"), states.last())
            initializeRns(coordinator, { config }, { error("unexpected radio start") }, states::add)
            assertEquals(RnsStartup(RnsStage.CORE, "原生库不可用"), states.last())
        }
    }

    @Test
    fun coreFailureOnlyReportsExceptionType() {
        val engine = object : RnsCoreEngine by RnsRuntimeCoordinatorTest.FakeRnsCoreEngine() {
            override fun start(
                config: RnsRuntimeConfig,
                identitySecret: ByteArray?,
                listener: (RnsCoreEvent) -> Unit,
            ): RnsCoreStatus = throw IllegalArgumentException("secret-runtime-value")
        }
        withRuntime(engine) { coordinator ->
            val states = mutableListOf<RnsStartup>()
            initializeRns(coordinator, { config }, { error("unexpected radio start") }, states::add)
            assertEquals(RnsStartup(RnsStage.CORE, "IllegalArgumentException"), states.last())
            assertFalse(coordinator.snapshot.value.lastError.contains("secret-runtime-value"))
        }
    }

    @Test
    fun radioFailureIsRedactedAndRetryClearsStaleError() = withRuntime { coordinator ->
        val states = mutableListOf<RnsStartup>()
        initializeRns(coordinator, { config }, { "缺少有效频道凭据" }, states::add)
        assertEquals(RnsStartup(RnsStage.RADIOS, "缺少有效频道凭据"), states.last())
        initializeRns(coordinator, { config }, { throw SecurityException("private") }, states::add)
        assertEquals("启动近场通信失败 · SecurityException", states.last().label)
        states.clear()
        initializeRns(coordinator, { config }, { null }, states::add)
        assertEquals(listOf(RnsStage.CONFIG, RnsStage.CORE, RnsStage.RADIOS, RnsStage.READY), states.map { it.stage })
        assertEquals("就绪", states.last().label)
    }

    @Test
    fun cancellationIsNotAStartupFailure() = withRuntime { coordinator ->
        val states = mutableListOf<RnsStartup>()
        assertThrows(CancellationException::class.java) {
            initializeRns(coordinator, { config }, { throw CancellationException() }, states::add)
        }
        assertEquals(RnsStartup(RnsStage.RADIOS), states.last())
    }
}
