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
export EIGOS_PG_SCHEMA=eigos_toc_storm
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
