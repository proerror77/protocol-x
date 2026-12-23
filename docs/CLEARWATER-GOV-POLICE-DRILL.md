# 富途女子冠军赛 · 清水湾自调度与政警协同实战沙盘 (`TocOperations@3.7.0`)

本迭代针对 **2027 富途女子高尔夫世界冠军赛（香港清水湾乡村俱乐部 CWBGCC）** 的真实地理瓶颈（**清水湾道 → 大坳门路回旋处警岗卡点 → 大环头道单通道 → 会所 3 车位窄落客湾**），在既有 `TocOperations@3.4.0` 基线之上以**零破坏 Overlay** 方式构建 `TocOperations@3.7.0`，支撑与香港赛事运营团队及政警联络席（HKPF 东九龙交通部/西贡分区、运输署 ETCC、消防处 FSD）的实战沙盘推演与压力测试。

---

## 1. `TocOperations@3.7.0` 增量建模清单（R1–R8 全合规）

| 类别 | 名称 | 核心职责与治理护栏 |
| :--- | :--- | :--- |
| **角色与点位扩展** | `EventMembership.role` / `Site.kind` | 新增 `agency_liaison`（驻 TOC 政警联络官）；`Site.kind` 新增 `checkpoint`（大坳门路警政卡点）与 `holding_area`（白水碗外围蓄车区、大环头道潮汐待行袋）。 |
| **双车流任务扩展** | `TransferLeg` 走廊属性 | 新增 `serviceClass`（`player_dedicated` / `vip_courtesy` / `staff_logistics` / `spectator_shuttle`）、`teeTimeAt`（LPGA 开球硬锚点）、`corridorPriority`（`1..4` 优先级）、`closedRoadPermitNo`（禁区通行证号）、`corridorHoldState` 与 `stagingBayId`（R1 绑定 `TransferLegStagingBay`）。 |
| **容量资源对象** | `StagingBay` (`ReservableResource`) | 将**会所落客湾（3 车位/15min 红线）**与**白水碗外围蓄车区（18 车位）**升格为可预约容量资源，从根源阻断车队倒灌大环头道主路。 |
| **政警管制观测** | `CorridorControlDirective` (`Observation`) | 记录 HKPF / TD_ETCC / FSD_EMS 道路管制态势（`open` / `tidal_single_lane` / `permit_and_player_only` / `emergency_all_hold`）、15 分钟过卡配额与延误。初始入站强制为 `unconfirmed`（R6），仅 `agency_liaison` 可执行 `ConfirmCorridorControlDirective`。 |
| **零 PII 协同单** | `AgencyCoordinationTicket` + `AgencyCoordinationTicketStatusLog` | **联络官席位制状态机**：`draft_requested -> relayed_to_agency -> agency_acknowledged -> cleared_window | denied_hold | cancelled`。仅携带脱敏呼号、禁区证批次、台数与总人数，**零球手/司机 PII 关联**。 |
| **研判与脱敏函数** | `EvaluateTeeTimeRisk` / `EvaluateClearwaterCorridorPressure` / `ReadClearwaterAnonymizedBrief` | 计算大坳门路过卡过载量、会所落客湾倒灌台数、LPGA 开球与热身窗口违约风险，自动生成「截大巴入白水碗蓄车区 + 球员专车分波绿波报批」方案与零 PII 警政通报报文。 |
| **最小权限 AI** | `GovPoliceLiaisonCopilot` (`AgentProfile`) | R8 强制排除 `Person`、`Player`、`HotelStay`、`ChannelMessage`；仅开放只读评估函数与 `SubmitScenarioReviewForMerge`，严禁 AI 伪造警方批复或越权改派现场车辆。 |

---

## 2. 四波次实战沙盘推演剧本与量化基线

直接运行命令行四波次全自动压测：

```sh
node foundry/clearwater/sandbox-gateway.mjs --run-all-waves
```

| 波次 | 沙盘注入态势 (36 活跃车次 + 2 台 QRF 备车) | 会所落客湾倒灌 (红线 0) | 大坳门路过载 (台/15m) | LPGA 开球违约 (红线 0) | 关键协同动作与治理验证 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Wave 1** | **07:00 HKT 早高峰双车流无序并发**：18 台专车 + 14 班坑口观众大巴 + 4 台工作车直奔 3 车位会所落客湾 | **16 台 (爆表)** | 0 | 0 | 暴露无蓄车截流必然倒灌大环头道主路、触发交警封场风险 |
| **Wave 2** | **07:20 HKT 大坳门路擦碰 + HKPF 单线潮汐管制**：限流 8 台/15min、走廊延误 +24 分钟 | **14 台** | **13 台** | **13 组违约** | 暴露单通道限流下，观众大巴占道直接拖垮早班 LPGA 球员开球时间 |
| **Wave 3** | **07:24 HKT 双车流削峰 + 联络官脱敏绿波报批**：16 台大巴/工作车压入白水碗蓄车区；联络官报批 `HKPF-EKT-0306-019` 专车每 15 分钟 3 台均衡放行 | **0 台** | **0 台** | **0 组** | 落客湾饱和度精准卡在 3/3 车位；0 球手 PII 外泄 |
| **Wave 4** | **07:35 HKT 山海盲区 RNS 故障换车 + 救护车逆行 8 分钟全封控**：`CWB-PL-03` 离线信封换乘 `CWB-QRF-01`；`FSD-HKPF-JT-088` 静默避让后转入受控放行 | **0 台** | **0 台** | **0 组** | 拦截非联络官越权确认、拦截旧任务/车辆版本并发覆盖，全程恢复 0 倒灌 |

---

## 3. 构建隔离制品包与启动 `TOC Web` 交互式沙盘指挥席

### 3.1 构建 `TocOperations@3.7.0` Foundry 安装目录

```sh
node foundry/clearwater/build.mjs /tmp/toc-clearwater-3.7.0
```

产出标准 `ontology-installation-v1` 目录（`manifest.json`、`toc-ontology.package.json`、`implementation.mjs`），可直接安装至隔离的 PostgreSQL + `@mdn-foundry/engine` 环境，且与引擎原生 `new Ontology()` 的 canonical SHA-256 摘要完全一致。

### 3.2 启动本机沙盘网关与 `TOC Web` 清水湾联动视图

终端 1 —— 启动 `TocOperations@3.7.0` 回环沙盘网关（默认 `127.0.0.1:18497`）：

```sh
export EIGOS_DEV_TOKEN="$(openssl rand -hex 24)"
node foundry/clearwater/sandbox-gateway.mjs --serve --port 18497
```

终端 2 —— 使用网关输出的 `TOC_EXERCISE_RELEASE` 启动 `TOC Web` 清水湾沙盘席（默认 `http://127.0.0.1:8459/`）：

```sh
export EIGOS_DEV_TOKEN="<同上令牌>"
export TOC_EXERCISE_RELEASE="27dbfe931ff3f9a91ef6b8514b2f317d56c84277ba79ad8ec2f620db35b263bf"
export TOC_CLEARWATER_DRILL=1
python -m toc_web.server
```

打开浏览器访问 **http://127.0.0.1:8459/**：
- 地图自动聚焦**清水湾半岛走廊**（坑口站 → 白水碗蓄车区 → 大坳门路警岗 → 大环头道 → 清水湾会所），走廊折线随政警管制等级实时变色；
- 右侧 **「政警」沙盘面板** 支持现场与赛事运营团队一键推演 **Wave 1～Wave 4**、以驻场联络官身份即时录入自定义 `HKPF / TD_ETCC / FSD_EMS` 管制令、开立零 PII 放行单并逐步演练 `通报政警 -> 录入回执号 -> 批复绿波放行 / 驳回截流`，以及点击任意球手专车核查 `TeeTime` 余量与地图点位。
