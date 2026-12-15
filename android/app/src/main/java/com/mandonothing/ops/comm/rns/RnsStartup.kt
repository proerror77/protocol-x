package com.mandonothing.ops.comm.rns

import kotlinx.coroutines.CancellationException

/** Only fixed labels and exception types reach diagnostics. Exception messages can contain credentials. */
internal enum class RnsStage(val label: String) {
    IDLE("未启动"), SERVICE("前台服务"), CONFIG("读取配置"), CORE("启动节点"), RADIOS("启动近场通信"), READY("就绪"),
}

internal data class RnsStartup(val stage: RnsStage, val failure: String? = null) {
    val label: String get() = failure?.let { "${stage.label}失败 · $it" } ?: stage.label
}

internal fun Throwable.rnsFailureType(): String {
    if (this is CancellationException || this is VirtualMachineError || this is ThreadDeath) throw this
    return javaClass.simpleName.ifBlank { "未知错误" }
}

internal fun initializeRns(
    coordinator: RnsRuntimeCoordinator,
    loadConfig: () -> RnsRuntimeConfig?,
    startRadios: (RnsRuntimeConfig) -> String?,
    report: (RnsStartup) -> Unit,
) {
    var stage = RnsStage.CONFIG
    try {
        report(RnsStartup(stage))
        val config = loadConfig() ?: return report(RnsStartup(stage, "缺少运行配置"))
        stage = RnsStage.CORE
        report(RnsStartup(stage))
        if (!coordinator.start(config)) {
            val snapshot = coordinator.snapshot.value
            val reason = if (snapshot.nativeAvailable) snapshot.lastError.ifBlank { "节点启动失败" } else "原生库不可用"
            return report(RnsStartup(stage, reason))
        }
        if (!coordinator.snapshot.value.running) return report(RnsStartup(stage, "节点未运行"))
        stage = RnsStage.RADIOS
        report(RnsStartup(stage))
        val failure = startRadios(config)
        report(if (failure == null) RnsStartup(RnsStage.READY) else RnsStartup(stage, failure))
    } catch (error: Throwable) {
        report(RnsStartup(stage, error.rnsFailureType()))
    }
}
