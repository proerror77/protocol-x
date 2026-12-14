# 现场定位与任务回执隔离验收

在仓库根目录使用已有的 Python 测试环境和支持 `req -addext` 的 OpenSSL 运行以下命令。

```sh
python -m pytest -q tests/test_field_acceptance.py tests/test_field_sources.py tests/test_resource_options.py tests/test_rns_envelopes_sync.py
```

测试使用临时 SQLite、合成活动成员和仅监听本机回环地址的 HTTPS 服务。Ops 通过实际的双向 TLS 连接读取合成 Marti XML，测试服务要求客户端证书并记录请求路径。FastAPI 应用处理设备绑定、定位、资格、候选计算、派单、回执及工作台查询。测试不启动后台轮询。Foundry 的查询、函数和动作响应由本地测试替身提供。

## 通过条件

1. Protocol X 主动分享请求重放返回同一结果。调度员对另一位成员确认设备绑定后，Ops 只读取所选 UID 的位置。两人都没有司机资格时，资源核对返回暂缓。
2. 逐人确认资格后，候选从零增加到两人。距离按合成上车点的直线距离排序。解除 ATAK 绑定后只剩一人，撤销另一人的资格后恢复暂缓。核对前后的任务、车辆分配和业务回执保持一致，Foundry 未收到写请求。
3. 独立的本地现场任务送达后，调度员能读到接收时间，任务仍待接单且版本不变。模拟 Foundry 拒绝首次接单时，Ops 回滚。再次明确提交成功后，任务版本只前进一次，现场进度不变。同一请求重放返回原回执，用新请求编号重送旧版本会被拒绝。
4. 已启用任务联动的主模式下，带签名的 RNS 接单和拒单由网关代传时，Foundry 收到的是经核实的原发送人身份。查询失败、指派不符或远端版本冲突时，本地任务、业务回执和信封记录一起回滚。成功后重复发送同一信封或通过 HTTP 重试同一请求，均复用原回执。
5. 新建的 Ops 现场任务（HTTP 或 RNS 派单）在 Foundry 尚无对应投影时，标记为 `pending_projection`（待同步）：终端送达回执仍可独立记录；接单/拒单、站点绑定与备选资源核对全部暂缓；若 Foundry 尚未核实活动或负责人的有效成员资格，投影入口阻断且禁止自动创建或绑定人员。仅在核实原派单回执、活动与成员资格并由指挥员勾选确认后，通过 `POST /api/events/{event_id}/transfers/{transfer_id}/context/reconcile`（`mode=project_field_task`）调用 `CreateTransferLeg` 投影并独立回读。
6. HTTP 或签名 RNS 的主模式接单/拒单在调用 Foundry 前先落盘 `field_action_journal` 意图记录；在活跃对账记录未结前，所有其他 `TransferLeg` 写入路径（含 `replace_resource`、接机计划保存与阶段确认、接机派发、接机推演下达与站点绑定）均返回 409 隔离；若远端超时/5xx（`uncertain`）或远端成功后本地提交失败（`remote_committed_local_failed`），任务自动进入 `uncertain_outcome` 隔离态，阻断新请求提交并禁止伪造确认。对账必须同时核对原任务、活动、负责人、车辆、Ops 版本、Foundry 版本与原请求编号：
   - 仅当 `remote_committed_local_failed` 或 `TransferLegDispatchStateLog` 唯一命中原 `requestId` 且远端推进至 `expectedRevision + 1` 时，才允许由指挥员确认执行 `commit_local_receipt` 补写原回执（含 RNS 信封去重记录），不再重复写 Foundry；
   - 当远端仍停留在 `expectedRevision` 且过程日志为空时，仅能说明尚未落盘而非终态未执行，**继续保持隔离**（禁止提前解除隔离）；可由原请求人使用同一 `idempotency_key` 与同一请求体按原 `expectedRevision` 幂等重放以获得远端终态（已落盘回执、单次提交或 4xx 终态拒绝）；
   - 仅当远端版本已严格推进至 `liveRevision > expectedRevision`（对原 `expectedRevision` 形成终态围栏）且 `dispatchState=assigned`、过程日志确认无该 `requestId` 时，才允许执行 `abort_uncommitted` 解除隔离（不伪造接单）；
   - 若远端状态变化但无法证实由原 `requestId` 提交，继续保持隔离并拒绝任何补写或解封。

## 验收边界

测试通过仅说明上述接口在隔离条件下协同工作。终端接收记录按活动、任务和人员关联，不能证明具体指令版本已送达。合成接单请求不能证明真人确认或服务完成。各场景独立，候选不会触发派单。

TOC 指挥台与「任务联动」面板分别展示**跨库状态**、**任务状态（本人接单/拒单）**、**终端送达**与**现场进度**四类事实；缺少 Foundry 证据或跨库结果未知时保持隔离，不自动改派、不重复执行、不伪造确认、不自动绑定人员或设备。

本演练不安装或发布 APK，不修改手机，不连接生产服务，不代填真实人员授权或资格。真机验收仍须由人员主动分享、授权人员分别核实绑定与司机资格，并在批准的测试活动中独立核对终端和 Foundry 的实际记录。
