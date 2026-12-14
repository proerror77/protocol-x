# TOC Foundry Solution (`@toc/foundry-solution`)

Project TOC 的 **MDN Man Do Nothing Foundry** 业务解决方案包，遵循 `@mdn-foundry/engine` v0.2.1 的 `ontology-installation-v1` 安装契约。

[3.4.0 Workshop、Apollo 与 Operator 联合验收](../docs/TOC-FOUNDRY-ACCEPTANCE.md)

## 隔离演练包 3.4.5

在仓库根目录执行 `node foundry/traffic/vehicle-build.mjs <3.4.4安装目录> <新目录>`。输入为 `reconcile-build.mjs` 生成的 3.4.4 包。构建器校验摘要和 `TransferLegVehicle` 关系，保留原实现文件，新增从 `Vehicle.transferLegs` 派生的 `assignedTransferCount`。核对备选车辆时需要该计数，缺失时不能推断车辆空闲。此命令仅生成本地安装包，不执行部署。

## 早期包结构（历史参考）

- `src/ontology.mjs`：TOC 双域（Golf + Conference）完整 `OntologyDocument` 源码，涵盖：
  - `WorkItem` / `ReservableResource` / `ProcessLog` / `Scenario` 四个 Interface
  - `Event` / `Person` / `TransferLeg` / `Vehicle` / `ArrivalPlan` / `ArrivalPlanReceptionStageLog` / `Session` / `Room` / `FlightObservation` / `TakObservation` / `OntologyScenario` 11 个 ObjectType
  - `ArrivalPlan.receptionStage` 声明式 **Machinery** 状态机（`pending -> met -> boarded -> hotelHandoff -> checkedIn`）
  - 原生 **Resource Reservation**（`AssignVehicle`、`RebookSessionRoom`）
  - 原生 **Scenario** 合并与 5 个不可变审阅 Action（HITL 硬护栏）
  - `DispatchCopilot` Agent Profile（只读观测 + 仅允许提交 Scenario 审批）
- `implementation.mjs`：可信实现包（注册 `handlers`、`effects`、`scenarioDecisions`、`agentInstructions`）
- `toc-ontology.package.json`：由 `npm run build` 生成的 `eigos-ontology-package-v1` 制品（含 canonical SHA-256 摘要）
- `manifest.json`：由 `npm run build` 生成的 `ontology-installation-v1` 安装清单

## 本地构建与验证

```bash
cd /Users/proerror/Documents/toc/toc-foundry-solution
npm run build
npm test
```

## 接入 MDN Foundry Engine 运行

1. 在 `MDN-Man-Do-Nothing-Foundry` 打包得到 `@mdn-foundry/engine` 和 `@mdn-foundry/sdk`（`npm run pack:release`）。
2. 准备 PostgreSQL 17 并设置环境变量：

```bash
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/toc_foundry"
export EIGOS_SOLUTION_MANIFEST="/Users/proerror/Documents/toc/toc-foundry-solution/manifest.json"
export TOC_EDGE_BRIDGE_URL="http://127.0.0.1:8000"
export TOC_EDGE_BRIDGE_TOKEN="<internal-bridge-secret>"
```

3. 初始化、发布并启动三进程组：

```bash
node node_modules/@mdn-foundry/engine/apps/engine.js check
node node_modules/@mdn-foundry/engine/apps/engine.js initialize
node node_modules/@mdn-foundry/engine/apps/engine.js publish

# 分别启动 Gateway (HTTP/MCP/A2A + /workbench/)、Worker、Indexer
node node_modules/@mdn-foundry/engine/apps/engine.js gateway
node node_modules/@mdn-foundry/engine/apps/engine.js worker
node node_modules/@mdn-foundry/engine/apps/engine.js indexer
```

4. 访问 Gateway 的 `/workbench/` 即可使用浏览器 Ontology 工作台，并通过 `grant-modeler <owner>` / `grant-reviewer <owner>` 配置双人审阅权限。

## 边缘兼容桥接边界（零破坏 Android/Web）

| 现有 TOC 路由 | 边缘层保留 | Foundry 承接 |
| :--- | :--- | :--- |
| `POST /api/events/{event_id}/actions` | 鉴权、JWT 转换 | 映射至 Foundry `AcceptTransfer` / `DeclineTransfer` / `AssignVehicle` / `ReschedulePickup` |
| `POST /api/events/{event_id}/arrival-plans/{id}/stages` | 鉴权 | 映射至 Foundry `AdvanceReceptionStage`（由 Machinery 校验门控与状态顺序） |
| `POST /api/rns/v1/envelopes` | 离线 Ed25519/ECDSA 验签、3 层去重、409 协商格式组装 | 验签通过后转调 Foundry Action / `RecordTakObservation` |
| `GET /api/events/{event_id}/tak/*` & CoT 入站 | OpenTAKServer TLS CoT 2.0 编解码 | 入站写 `RecordTakObservation`；出站由 Foundry `DispatchTakCot` Outbox 驱动 |
| LiveKit PTT / 流式 ASR | 实时音频流、话权租约、转写 | 转写结果作为只读观测触发 Foundry `Indexer -> Automate -> DispatchCopilot` |

### 3.0.3 现场回执与升级

- 现场发送默认关闭。仅在已授权的独立试点环境配置 `OPS_FOUNDRY_MODE=primary`、`OPS_FOUNDRY_DELIVERY_EVENT_ID`（单个活动）、试点身份和匹配的桥接密钥。历史导入、回放及影子环境应与现场使用独立的 Worker、出站队列和凭证。不要在切换后重放演练期间的积压任务。
- Worker 从运行时取得 effect ID。3.0.3 的四个出站定义带上动作执行前的 expectedRevision。升级前核对旧队列，旧记录缺少版本时将被拒绝。回调读回当前对象、活动、动作后版本和目标属性。一次版本检查与实际发送之间仍有时间差。
- 接待节点只在全员达到该阶段后向 Foundry 提交。TAK 的成功凭据是 OpenTAKServer 回读同一条 GeoChat。换车消息只发送至当前司机唯一的有效设备，LXMF 的成功凭据是该消息的传输回执。两者均不能证明人员已确认或服务已完成。
- 503 表示没有足够的送达证据。使用同一 effect ID 重试。RNS 的 sending 或 dispatched 只读回记录，只有尚未找到路径的 path_pending 允许重新尝试排队。进程在登记后崩溃、最终回执丢失或失败时，需核对原始消息再人工处理。不要创建替代指令掩盖未知结果。
- HTTP 主模式在本地写事务内完成校验后调用远端，远端拒绝使本地事务回滚。远端慢请求会占用写锁。跨库提交仍可能出现远端已成功、本地提交失败的情况，恢复时须核对原请求 ID。资源预约沿用两小时窗口，优先取 Foundry 的 pickupAt，缺失时取本地计划时间，缺少有效时区时禁止转发资源变更。
