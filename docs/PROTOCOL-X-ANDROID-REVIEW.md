# Protocol X Android 技术栈复核

复核基线为 main 的 89c484e，应用 ID 为 com.mandonothing.ops，版本 0.28.1。保留 android/app 作为现场产品。独立演练仅用于验证，不能形成第二套移动端发布与登录流程。

## 先恢复原应用

- 原始 main 无法编译，MainActivity 调用了不存在的网页 Passkey 及无线电省电设置方法。复用已在 TOC 方案分支使用的原生 Credential Manager 登录与通信诊断。未实现的省电切换入口移除。若后续接入网页身份交接，需要一起交付客户端和服务端的状态校验与兑换契约。
- 保留 minSdk 26。蓝牙 L2CAP 与基于 Builder 的 Wi-Fi Aware 数据通路要求 API 29。Android 12 系列请求精确位置时同时请求粗略位置。维持位置权限的版本上限与用户手动授权流程。
- RNS 与到达提醒共用 dataSync 预算。新增 RNS 超时退出，销毁阶段保留配置和待发队列。后续需验证 Android 15 后台长时间切换、重连和收件幂等，见 [前台服务限制](https://developer.android.com/develop/background-work/services/fgs/timeout)。
- Android 侧 UniFFI 文件含兼容处理。重新生成时须保留 API 33 前的 JNA 清理器回退、API 28 前的句柄保活及对应调用，并重跑 lintDebug。Rust ABI 不变。

## 版本判断与后续验证

| 范围 | 结论 | 验收依据 |
|---|---|---|
| Kotlin 2.3.20、AGP 8.13.2、Gradle 8.13、JDK 17 | 本轮保留 | 现组合可构建，先解决业务代码与平台兼容问题 |
| compileSdk 36、targetSdk 35 | 单独验证 target 36 | [Android 16 行为变化](https://developer.android.com/about/versions/16/behavior-changes-16) 影响返回导航、边距及大屏显示，需检查对讲键、键盘和横屏 |
| LiveKit Android 2.30.0 | 独立评估 [2.32.0](https://github.com/livekit/client-sdk-android/releases/tag/v2.32.0) | 对比首字、抢话、快速松手、锁屏接听、蓝牙路由与断网重连，不能仅凭 Web 音频结果升级 |
| AndroidX Credentials 1.5.0 | 两个凭据组件一同评估 [1.6.0](https://developer.android.com/jetpack/androidx/releases/credentials) | 按已签名包验证邀请注册、登录、取消、无凭据及邮件入口 |
| Rust RNS、JNA、Sherpa ONNX | 保留原生边界，按 ABI 验收 | Debug APK 的 arm64-v8a 和 x86_64 ELF LOAD 对齐检查通过。Lint 单独报告 JNA x86_64 警告。三个 32 位 LiveKit 或 WebRTC 库为 4 KB 对齐。RNS 仅打包了两个 64 位 ABI。发布前须在 [16 KB 环境](https://developer.android.com/guide/practices/page-sizes) 验证签名产物及加载结果 |
| 原生 Views 与协程 | 逐步拆分 MainActivity | 优先提取频道连接、任务状态和身份恢复，保留 VoiceSessionService、VoiceChannel 和既有离线队列 |

## 复验

在 android 目录运行 `./gradlew :app:testDebugUnitTest :app:assembleDebug :app:lintDebug`。ChannelLeaseTest 需要配套 8457 本机演练与 TOC_LK_OPERATOR，仅使用临时演练凭据。未设置会跳过。复验外部环境变化时用 `./gradlew :app:testDebugUnitTest --tests '*ChannelLeaseTest' --rerun-tasks` 或让该测试任务重新运行。该项覆盖原 OpsClient 的入会、无媒体参与者的拒绝及跨频道拒绝。它不验证手机音轨，也不取代原系统的成员认证。
