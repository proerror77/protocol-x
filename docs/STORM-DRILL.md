# 香港机场接驳台风演练

本次评审使用 Protocol X 主线 89c484e、地图 d178c23、回执 fa0824f 和 MDN Foundry 92deae1（0.20.2）。范围是本机合成演练。没有接入运营天气、现场摄像头或真实人员，也不会把 OpenSky 区域航空器当作旅客航班。

## MDN 能力与本次边界

| 机制 | 核对位置 | 实施与缺口 |
| --- | --- | --- |
| 持续观测 | packages/runtime/observation-interests.ts 的 start、scanCommittedChanges、scanOne | 原生 Interest 依赖 process、完成状态和 deadline。TOC 新增与 TransferLeg 相连的 InformationRequirement，演练按来源时效在本地每 5 秒复核。未注册生产 Interest。 |
| 自动化与排队 | automation.ts 的 rule、publishWorkflow、runOne 和 effects.ts 的 enqueue | 当前演练的核实请求按需求去重，缺失、过期或冲突时保持同一个编号。不启动真实 Worker。生产需把请求指派给获授权的 WorkItem 执行者。 |
| 审阅与合并 | scenarios.ts 的 inspectReview、mergeInto，decision-loop.ts 的 composeDecisionSupport | 在隔离库调用原生 ReschedulePickup、SubmitScenarioReviewForMerge、ApproveAndMergeScenarioReview，读回 TransferLeg。修正原适配器的单参数 validateApproval(context) 和布尔返回值。两主体分别为演练规划员和审阅员，由同一演练者操作。 |
| 依赖与结果 | decision-evidence.ts 的 captureProposalReads、replayRead，decision-loop.ts 的 confirmOutcome | 记录来源版本、时间、规则、指令、审阅快照、接管代次与结果。新证据撤销待审方案，已写入的演练时间保留，现场执行阶段产生停止请求。尚未实现所有业务对象的通用依赖图和结果回填。 |
| 预约 | resource-reservations.ts 的 forAction、finishEffect | 只比较三组假设的时间和增量费用。审批仅在演练库写入接驳时间，绝不预约车辆。 |
| 组织和离线 | access.ts、scenarios.ts 的权限与快照检查，effects.ts 的租约 | 单写席位、版本和命令回执仅供演练。席位切换由本机模拟，不能代替认证、离线租约、跨组织撤权或物理设备验收。 |

## 启动与复验

需要本机 Python 环境、Node 22、已有依赖的 MDN 源码和独立的 PostgreSQL 17。下面以本机独占的临时数据库为例。仅在没有现场凭证、没有试点令牌的终端执行。数据库与演练 SQLite 文件要配对保留，禁用所有真实外发出口。

```sh
export TOC_STORM_ENGINE=/absolute/path/to/MDN-Foundry
export EIGOS_SOLUTION_MANIFEST="$PWD/foundry/manifest.json"
export EIGOS_PG_SCHEMA=eigos_toc_response
docker run --rm -d --name toc-storm-test -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=synthetic-only postgres:17-alpine
export TOC_STORM_DB="postgresql://postgres:synthetic-only@$(docker port toc-storm-test 5432/tcp)/postgres"
(
  cd "$TOC_STORM_ENGINE" || exit 1
  export DATABASE_URL="$TOC_STORM_DB"
  for step in check initialize publish; do node --import tsx apps/engine.ts "$step" || exit 1; done
  for owner in exercise-planner exercise-reviewer; do node --import tsx apps/engine.ts grant-business "$owner" || exit 1; done
)
python run.py --port 8386 --db /tmp/toc-storm-test.db
```

使用 Chrome 打开 /static/storm.html。运行 `python3 scripts/check_storm.py 8386` 验证页面到 PostgreSQL 和历史回放。运行 `python -m pytest -q tests/test_storm.py` 检查故障、超时、重复回执和现场表无新增写入。停止演练服务后才可停止专用临时容器，停止会丢失此容器数据。

## 交接与恢复

交接时记录带 run 参数的页面地址、当前席位与代次、缺口编号、审阅快照和待确认指令。切换席位后，旧指令不能确认新请求。执行中收到停止请求必须等待停止回执。回放只读本地历史。结束关注会停止该次监测，保留历史。

SQLite 保存演练历史，MDN 保存信息需求和方案，两边不具备分布式事务。MDN 超时或写入中断后应先核对原 run、Scenario 和 TransferLeg，避免重复操作。演练使用固定规则和手动注入观测。未做广域断网、多站点故障、真实路况、容量或连续值班验收。

## 路线影响与处置

独立演练使用 eigos_toc_response 与 SQLite 的 .responses 文件。不要在仍运行 3.1.0 的 eigos_toc_storm 中覆盖发布。接入地图需同时包含 #36 的路线入口，配置本机 OPS_HK_OSRM_PORT 并使用对应香港路网。入口只在本机演练调度员选中有效路线时开放。地图发送两处坐标和所选候选摘要，服务端重算并核对摘要。路线变化返回 409。每次显式进入都会创建独立合成 TransferLeg，不修改实际接送任务。

RegisterShuttleRoute 建立起始记录和 ImpactTransfer 链接。每次观测、审阅、接管或回执使用同一 run 的递增序号调用 RecordRouteImpact。MDN 编辑函数 EvaluateRouteImpact 在事务内核对四项信息需求的版本、证据摘要、来源和任务，归档旧记录，写入新 RouteImpact 并关联原任务。记录含路线指纹、静态车程、触发事件、阶段、责任席、处置及规则版本。evidence 中保留观测、核实请求、候选、命令、审阅与回执。原始折线仅保存在本地演练库。

- 缺少证据时，要求责任席补核。冲突和过期均阻止提交。
- 封闭按原线中间顶点附近 200 米模拟，有限尝试四处途经点，检查所有相邻点间线段的最近距离。只在候选通过检查时保留绕行供审阅。未找到则暂停。路况来自演练输入，OSRM 仅提供静态路网。搜索非全局最优，不能证明道路实际可通行。
- 台风升级和航班延误触发时间复核。恢复需重新比较，原审批不复用。已发送时先等停止回执。结束时归档。
- 本地先保存待写入的影响快照，重试使用相同请求 ID。写入未确认时禁止下一步。此前开立任务、更新信息需求与 Scenario 的调用仍跨库，异常需按原 ID 对账。

运行 `python3 scripts/check_route_impact.py 8416` 验证地图到审批及回放。独立读回时按 run 替换下面的 psql 变量，核对每版都关联原接驳任务。此处的 approved 只涉及隔离库中的接驳时间。

```sql
SELECT o.id, o.properties->>'event' AS trigger_event, o.properties->>'response' AS response,
       o.properties->>'owner' AS desk, o.properties->>'status' AS status,
       (o.properties->>'evidence')::jsonb #>> '{detour,clearance}' AS clearance_m
FROM eigos_toc_response.objects o
JOIN eigos_toc_response.links l ON l.from_id=o.id AND l.type='ImpactTransfer'
  AND l.projection=o.projection AND l.owner=o.owner
WHERE o.type='RouteImpact' AND l.to_id='exercise-' || :'run'
ORDER BY (o.properties->>'sequence')::int;
```

## 3.3.0 并发异常和交接

3.3.0 以新的隔离库 eigos_toc_response 和 .responses 文件运行。原 3.2.0 的 eigos_toc_impact 和 .impact 文件须成对保留，用原版本回放。不要将旧演练直接指向新库。

每个 InformationRequirement 对应一个 OperationalResponse，通过 ResponseRequirement 关联，再由 RequirementTransfer 关联到 TransferLeg。RecordRouteImpact 在同一事务内评估四项证据，更新变化的处置对象并将当时的全部状态保存到 RouteImpact.responses。总览仅展示最优先的措施，处置区同时展示各责任席的在办事项。

| 事件 | 责任席与措施 | 结束依据 |
| --- | --- | --- |
| 路口断流、冲突、封闭 | 交通席核实或查找绕行，不能证明候选避开模拟封闭区时暂停 | 有效通行观测 |
| 车辆失联 | 车队席联系司机并核对位置 | 恢复有效定位 |
| 台风影响扩大 | 气象席复核接驳窗口 | 观测回到演练基线 |
| 航班延误 | 到港席复核接机时间 | 新的准时观测 |

处置跟进绑定来源、异常首次出现的序号、当前席位及演练版本。重复异常使用新序号，旧回执无法确认。接手只表明正在跟进。过期和失联不会标为恢复。演练结束时仍在跟进的异常归档为 unresolved。审批与模拟下发前再次比对 MDN 保存的选择、原审阅、四项需求版本以及接驳任务实际版本，回放不会触发处置。

运行 `python3 scripts/check_responses.py 8426` 覆盖并发、接手、部分恢复、复发、拒绝旧回执、归档及回放。可用演练地址中的 run 参数独立查询对应记录。

```sql
SELECT r.id, r.properties->>'owner' AS desk, r.properties->>'episode' AS episode,
       r.properties->>'outcome' AS outcome, r.properties->>'resolvedAt' AS recovered
FROM eigos_toc_response.objects r
JOIN eigos_toc_response.links l ON l.from_id=r.id AND l.type='ResponseRequirement'
  AND l.owner=r.owner AND l.projection=r.projection
JOIN eigos_toc_response.objects q ON q.id=l.to_id AND q.type='InformationRequirement'
  AND q.owner=r.owner AND q.projection=r.projection
WHERE r.type='OperationalResponse' AND q.properties->>'transferId'='exercise-' || :'run';
```

验收用两个演练身份和合成观测，席位由同一演练者切换。实际责任人认证、向第三方通知、实况采集、真实车辆处置均未开启。仅覆盖当前接驳任务的四类需求。
