# TOC 作为 Foundry Solution 的隔离验收

本次只在本机合成环境操作，使用 MDN-Foundry PR #111 的 d39b8dd、MDN-Apollo 的 0be4ff3、Protocol X 的 #37 和 #36。主仓库、手机中的正式应用和现有 ATAK 配置保持不变。各项状态以实际读回为准。

## 职责与验收矩阵

| 阶段 | 验证过的行为 | 未验证或未迁移 |
| --- | --- | --- |
| P0 资产与权威 | 场景以 Foundry 的 TransferLeg 为权威。#33、#36 的现有地图为专业工具，#34、#35、#37 为接入及回归基线 | 其余旧接口仍可写旧库，未作生产切换 |
| P1 Workshop | 扩展已有 SolutionView 和受信组件注册。授权列投影、检视器、筛选、切换清理、5 秒任务刷新 | 可视化布局设计器、多屏跨页选中、完整组件目录 |
| P2 地图 | 在 Workshop 内用本机 Cesium 与香港 5 m DTM 显示三维地形和 50 m 等高线。地点与对象详情双向联动 | 路线规划和回放仍在专业视图。未完成多地区瓦片、全量订阅或超大对象集性能验收 |
| P3 Solution | 以 mdn-solution-package-v1、客户 overlay、受信实现安装，重复安装返回相同 ID。16 个视图通过原生 installed_solution_views 读回 | 尚未发布生产制品 |
| P4 Operator | 单一会员关联独立 Android 演练端和合成 TAK 端。协议复用 OperatorClient。司机不符、终端吊销、错误修订均被拒绝 | 真实 ATAK 证书、OpenTAK 双向转送及第二台真机未验。独立演练使用固定测试绑定，无生产身份委托 |
| P5 输入 | 合成 TAK 输入通过原生 Task 和 Worker 写为 unconfirmed 观测。CSV 经快照、Pipeline、Indexing 写入结果对象 | 没有开启外部位置、天气、航班、视频、实时交通等实况采集 |
| P6 自动化 | 接单触发 TransferLegDispatchStateLog 状态变化，Observation Interest 收到完成状态，Object Rule 与 Workflow 新建上车点核实需求 | 台风演练的时钟、规则输入与部分编排仍依赖本地演练服务 |
| P7 决策 | 原生资源预约、审批快照、过期快照拒绝、Scenario 原子合并、DecisionLoop 复盘和下一场景召回 | 两个身份由演练脚本操作。Worker 使用明确 Action 输入，无模型推理证明 |
| P8 现场 | 手机读到已分配任务，设备回执与接单动作分离。重复提交只有一份接单。审批后手机读回 v5 | 尚未验证乘客交接、实况通知、真实任务结果。演练 Outbox 的 2 条频道通知和 1 条 RNS 下发保持 pending |
| P9 离线 | 模拟连接失败，重新创建队列实例后重试原版本和键。独立演练验证席位接管、旧指令拒绝和停止确认 | 真实断网、多站点、离线授权租约及多设备冲突 |
| P10 Apollo | 临时签名、Hub/Spoke、本机适配器在另一隔离库安装，二次对账 in_sync。数据库副本升级 3.4.1。带 Pipeline 的直接回滚被拒，另库恢复基线并比对 | 未部署生产、未执行数据迁移式在线回滚，未验证跨主机签名分发 |
| P11 交付 | 设备、HTTP、浏览器、原生运行时和存储独立读回 | 连续试运行、成本、容量、值班交接及人工效果评估待执行 |

## 复现环境

需要 Node 22、带匹配依赖的 Foundry 与 Apollo 源码、Docker、Python Playwright 和 Chrome。使用独占本机演练库。进入 Protocol X 仓库后设置下列环境。所有密钥都由操作者在本机新建，不放进 URL、源码和日志。

```sh
export TOC_HOME="$PWD"
export ENGINE=/absolute/path/to/MDN-Foundry
export TOC_APOLLO=/absolute/path/to/MDN-Apollo
export TOC_GEODATA=/absolute/path/to/terrain/data
export TOC_PG_CONTAINER=toc-evidence-local
docker run --rm -d --name "$TOC_PG_CONTAINER" -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=synthetic-only postgres:17-alpine
export DATABASE_URL="postgresql://postgres:synthetic-only@$(docker port "$TOC_PG_CONTAINER" 5432/tcp)/postgres"
export EIGOS_PG_SCHEMA=eigos_toc_workshop4 TOC_DEST_SCHEMA=eigos_toc_workshop5
export EIGOS_AUTH_MODE=development HOST=127.0.0.1 PORT=18480 PUBLIC_URL=http://127.0.0.1:18480
export EIGOS_DEV_TOKEN="$(openssl rand -hex 32)"
export TOC_EXERCISE_KEY="$(openssl rand -hex 32)"
unset TOC_EDGE_BRIDGE_URL TOC_EDGE_BRIDGE_TOKEN
cd "$ENGINE"
node --import tsx "$TOC_HOME/foundry/workshop/install.mjs"
node --import tsx "$TOC_HOME/foundry/workshop/apollo.mjs"
export EIGOS_PG_SCHEMA="$TOC_DEST_SCHEMA"
node --import tsx "$TOC_HOME/foundry/workshop/seed.mjs"
node --import tsx "$TOC_HOME/foundry/workshop/tak-task.mjs"
```

TOC_GEODATA 需要 cesium-1.130.0 和 hk-terrain 两个子目录，见 #36。演练组合构建从 Foundry 源码载入决策接口，将独立 Workshop 制品输出到忽略的 data/workshop 目录。它在基础 TOC 包上增加两种对象、数据源和决策策略。基础安装清单与 Workshop 安装清单不能混用。Apollo 只负责签名归档的分发、验证和调用适配器，适配器需预安装受信宿主、匹配源码及运行依赖。演练公私钥和 Hub 临时数据仅在单次验收中有效。

在同一环境下分别启动 `node --import tsx "$TOC_HOME/foundry/workshop/gateway.mjs" --prebuilt` 和 `node --import tsx "$TOC_HOME/foundry/workshop/field.mjs"`。浏览器访问 http://127.0.0.1:18480/workbench/ 并使用本机开发凭据，从业务应用进入 project-toc。可运行 `python3 "$TOC_HOME/scripts/check_workshop.py" --show` 在单独窗口查看，或使用 --watch 等待真机接单。仅受信演练用户可使用。所有演练入口限本机，严禁使用真实坐标、人员数据或生产凭据。

## 设备和回执

仅在获授权的测试设备上部署 :exercise 与配套的仪器测试包。使用 SDK 36、JDK 17 和显式 ANDROID_SERIAL。部署前核对应用 ID、端口、设备用户与绑定文件。独立包只有网络权限，无法读取正式包登录状态。生产应用使用原本的接单契约；演练收件回执额外要求 expected_version。

```sh
cd "$TOC_HOME/android"
./gradlew -PtocExercise=true :exercise:assembleDebug :exercise:assembleDebugAndroidTest
adb -s "$ANDROID_SERIAL" install -t exercise/build/outputs/apk/debug/exercise-debug.apk
adb -s "$ANDROID_SERIAL" install -t exercise/build/outputs/apk/androidTest/debug/exercise-debug-androidTest.apk
adb -s "$ANDROID_SERIAL" reverse --no-rebind tcp:18481 tcp:18481
adb -s "$ANDROID_SERIAL" shell run-as com.mandonothing.ops.exercise mkdir -p files
printf '%s' "$TOC_EXERCISE_KEY" | adb -s "$ANDROID_SERIAL" shell -T 'run-as com.mandonothing.ops.exercise sh -c "umask 077; cat >files/exercise-token"'
adb -s "$ANDROID_SERIAL" shell am instrument -w com.mandonothing.ops.exercise.test/androidx.test.runner.AndroidJUnitRunner
```

首次接单后等到核实需求出现，运行如下命令。离线测试使用不可用的本地端口，不改变手机的网络设置。只在新的独立库中对未接单任务运行 verify-guards.mjs，以隔离第二个合成身份和撤销用例。退出演练后用 `adb -s "$ANDROID_SERIAL" reverse --remove tcp:18481` 移除这条测试转发。

```sh
cd "$ENGINE"
node --import tsx "$TOC_HOME/foundry/workshop/retrospective.mjs"
node --import tsx "$TOC_HOME/foundry/workshop/verify.mjs"
bash "$TOC_HOME/foundry/workshop/restore-check.sh"
```

如需接入 #36 地图和 #37 路况演练，请在两份改动的组合工作区使用独立 SQLite 文件，设置 TOC_WORKSHOP_EXERCISE_SCHEMA 为上面的目标 schema、TOC_STORM_ENGINE 为 ENGINE、TOC_STORM_DB 为 DATABASE_URL、OPS_HK_OSRM_PORT 为本机路网端口，并确保 data/workshop 下有该安装清单。演练路线生成独立 TransferLeg，不会覆盖真机接单的 hk-shuttle-01。现场接口只允许演练中预置的一个任务。

## 交接与回退

- 本机验收安装 ID 为 b104646b-9b59-413c-bfc1-aafb38fcbc71。制品包摘要 786519de45618faee5bac41b7f9c050498f33fd12ef5a8f22d0a10b9680c9972，激活版本 d7e6c99873644c62165b935cf72a3c0c4810f16579c365a4e2112098e0334013。重新安装时安装 ID 与激活版本可能变化。
- 确认 Workshop、Operator 收件箱和 PostgreSQL 的 transfer ID、修订及状态一致。核实未完成的观察、异常和出站任务。已提交、传输成功、人员接单与任务交付分别记录。合成耗时 38 分钟只用于验证决策复盘。
- 发现发布版本不一致、过期绑定或重复接单，立即停用该演练入口，保留原始任务与回执。禁止把 pending 数据导入生产，也不要启动连接实际服务的 Effects Worker。
- 升级前保存数据库、输入快照、宿主版本、签名归档、安装清单及 overlay。恢复时在独立库安装 btree_gist 后读回。restore-check.sh 只验证数据库快照及副本升级，生产切换前仍需核对增量写入、外部数据和设备队列。

## 可选的三人交接演练

使用全新的本机合成 schema 和独立凭据。开关仅用于本机单用户演练，浏览器中的角色可自由切换。不要部署到共享网络。保持外部桥接和外发 worker 关闭。按照上面的环境说明准备本机数据库、引擎及 TOC_HOME，再在引擎根目录运行以下步骤。这里直接安装到独立 schema，无需替换原演练包。

```sh
export TOC_HANDOFF_DRILL=1 PORT=18490 PUBLIC_URL=http://127.0.0.1:18490
for step in install seed handoff-seed; do
  node --import tsx "$TOC_HOME/foundry/workshop/$step.mjs" || exit 1
done
node --import tsx "$TOC_HOME/foundry/workshop/gateway.mjs" --prebuilt
# 在另一终端按相同配置启动独立现场适配器
node --import tsx "$TOC_HOME/foundry/workshop/field.mjs"
```

保存安装输出中的 release 给独立 TOC Web 使用。演练任务为 hk-shuttle-01，初始司机 HK-01，HK-02、HK-03 为候选。RequestHandoff 保留原司机，可由 WithdrawHandoff 撤回。ReleaseToDriver 要求候选匹配并按版本原子更改司机关联与状态。现场适配器校验原司机，浏览器由本机模拟器校验所选角色。断联时保留待确认状态。新司机还须按新版本收件并接单。未实现跨任务排班冲突检查。演练使用 ChannelMessage 记录指挥席和司机的文字沟通，语音流不写入 Foundry。

获准使用独立 Android 包时在 android 下构建，使用 `./gradlew -PtocExercise=true -PtocHandoff=true :exercise:assembleDebug :exercise:assembleDebugAndroidTest`。沿用上面的显式设备和用户核对流程，包名改为 com.mandonothing.ops.exercise.handoff 和同名 .test，端口为 18491，使用本次独立 TOC_EXERCISE_KEY 写入私有文件。不要覆盖原安装或改动 18481。HK-01 可通过测试包收发文字和刷新任务。接单仪器测试前需先将任务交给 HK-01 并保持 assigned，然后由指挥席发一条带随机编号的消息。测试包回传末八位编号，验证错误版本被拒绝、离线重试和接单幂等。另开指挥席核对消息、回执版本和新任务状态。

## 独立指挥席的路线 Function 与 Action

针对新的独立演练 schema，先按三人交接章节配置。再设置以下参数，使用 MDN-Foundry main 的 ddd9517（包版本 0.20.2）运行 install、seed、handoff-seed 和 gateway。保留上一套演练的 schema 和进程。此次主线使用标准 list 视图，后台入口不依赖空间 widget 分支。指挥席由独立 TOC Web 承担。

```sh
export TOC_ROUTE_REVIEW=1 TOC_HANDOFF_DRILL=1
export PORT=18493 PUBLIC_URL=http://127.0.0.1:18493
cd "$ENGINE"
for step in install seed handoff-seed; do
  node --import tsx "$TOC_HOME/foundry/workshop/$step.mjs" || exit 1
done
node --import tsx "$TOC_HOME/foundry/workshop/gateway.mjs" --prebuilt
```

- PlanShuttleRoute 在受权对象上下文读取合成 TransferLeg、起点与终点 Site。只允许香港坐标，在引擎所在的回环网络访问 15051 的 OSRM。路网无实时交通数据。
- ReadShuttleRouteBoard 从 RouteImpact 推导当前状态。最近 50 条之外保留当前关联的批准记录。ReadShuttleRoute 只对待审或仍然有效的批准记录返回经摘要核实的几何。方案身份和提交时任务版本都保留。
- ProposeShuttleRoute 写入独立的路线证据和 ImpactTransfer 关联。Web 适配层重新计算候选，Action 校验任务版本、摘要、度量及五分钟时效。ApproveShuttleRoute 同时更新方案和任务的批准引用。RejectShuttleRoute 保留驳回证据。审批不通知人员，不创建执行命令。
- 新任务版本、换人或超时让旧批准失去当前效力。历史审阅结论保留。演练只允许一个合成任务。版本判断尚未覆盖天气、外部路况或路网文件的独立更新。

在配套 TOC Web 完成 scripts/check_route_review.py 后，从相同引擎根目录执行 `node --import tsx "$TOC_HOME/foundry/workshop/verify-route-review.mjs"`。它绕过前端直接验证过期输入、篡改摘要、错误任务版本与试图重绑旧方案均被拒绝。演练使用本机开发身份，双窗口检查并未证明独立人员审批或生产环境的授权隔离。

## Machinery 交接与路线流程

在全新的合成 schema 启用上述路线演练，并在 install 之前加上以下设置。使用独立、非生产 PostgreSQL 17，数据库容器须使用命名持久卷，避免容器随 Docker 重启销毁后历史不可恢复。保留旧 schema，不在旧安装上直接替换实现包。

```sh
export TOC_MACHINERY=1 PORT=18494 PUBLIC_URL=http://127.0.0.1:18494
```

1. 按路线章节执行 install、seed、handoff-seed，启动 gateway，使用 install 输出的 release 固定 TOC_EXERCISE_RELEASE。继续保留 TOC_HANDOFF_DRILL 与 TOC_ROUTE_REVIEW。Machinery 增加 TransferLegHandoffStateLog 和 RouteImpactReviewStateLog，接驳主流程与交接并行，路线审阅是子流程。交接申请保护原司机责任，确认停止时同时修改交接和执行状态。完成任务须处于无交接状态，路线审核还要求关联任务已接单。未收到、未接单、已过期等判定仍需现有领域条件共同校验。
2. 按 TOC Web 评测说明启动隔离 MDN Agents 0.3.0，限定 127.0.0.1:18798。使用其专用开发令牌 MDN_AGENTS_DEV_ADMIN_TOKEN。一次性为合成流程新建无工具的 mock Agent 和会话，或指定此演练已建立的同一会话。示例在 Node 22 执行，只有第一次配置时运行。

```sh
export TOC_MACH_SESSION="$(node --input-type=module <<'JS'
const create=async (path,data)=>{
  const response=await fetch('http://127.0.0.1:18798/api/'+path,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.MDN_AGENTS_DEV_ADMIN_TOKEN},
    body:JSON.stringify(data)});
  if(!response.ok) throw Error(path+' '+response.status);
  return response.json();
};
const agent=await create('agents',{name:'TOC Machinery rehearsal',kind:'assistant',provider:'mock',
  model:'mock-1',system_prompt:'Observe synthetic process updates. Never dispatch.',tools:[]});
const session=await create('sessions',{agent_id:agent.id,title:'TOC Machinery rehearsal'});
console.log(session.id);
JS
)"
mkdir -p "$TOC_HOME/data/workshop/$EIGOS_PG_SCHEMA"
export TOC_MACH_STATUS="$TOC_HOME/data/workshop/$EIGOS_PG_SCHEMA/worker-status.json"
cd "$ENGINE"
node --import tsx "$TOC_HOME/foundry/workshop/machinery-worker.mjs"
```

3. 每个独立演练库只运行一个该 Worker，不能和其他任务共享队列。它使用 Foundry 原生 watchMachinery、ChangeSubscriptions、ObservationInterests、Automation 和 ProcessNotifications，在同一会话投递已提交变更。默认不消费业务外发 Outbox，不执行实际调度。人员交接和路线提交产生站内通知，等待原司机停止超过 300 秒、派发后超过 900 秒未接单分别触发提醒。撤回后前一个状态的延迟通知应由当前状态核验拦截。路线状态的提交与失效由 Function 和 Action 复核，保留当时的历史审批。
4. Worker 只在变更扫描追上且关联任务已完成后取消过期的路线订阅。失败状态保留供核对。进程重启沿用原 schema、会话和订阅请求键，不得把确认过的旧事件投向新会话。隔离 Agents 的内存库重启后不具备跨进程持久性。
5. 先执行 Web 侧双窗口路线测试，再执行三人交接测试。待队列收敛后从引擎目录运行 `node --import tsx "$TOC_HOME/foundry/workshop/verify-machinery.mjs"`。逐条核对原会话中的请求 ID、订阅、对象和提交区间，检查每条事件仅有一份。事件投递无法证明模型已读取或决定下一步。

## 受控接驳时间比较与结果复核

配套 TOC Web 使用 foundry/workshop/decision-desk.mjs。该适配器仅用于上述本机单任务演练，使用启动配置中的专属 schema、固定 release 与现有 Node 22、tsx 运行时。不要将它注册为任意指令执行服务。

- prepare 读取已接单的 hk-shuttle-01，通过 PlanShuttleRoute 取得任务两端的静态驾驶时长。方案 A 在预计就绪时出发，B 增加集合等待时间。两个持久化 Scenario 分别演练 ReschedulePickup 并生成固定审阅快照。不会合并到当前任务。需求与既往决策版本参与内容摘要。保守预留值为本任务已核实合成样本中的最大正偏差，不能据此推断一般延误概率。
- approve 仅供 Web 人工选择分支调用。五分钟窗口内重新核验任务、司机、路网、信息需求、历史决策和 Scenario 快照。以 exercise-reviewer 身份执行 ApproveAndMergeScenarioReview，保留理由、放弃项、预期耗时和关联证据。合成演练的多个身份仍由同一服务操作，不证明独立人员授权。没有启用任何外部通知发送器。
- report 按人员、任务修订、决策修订和核实窗口接收合成耗时。经 exercise-feed、InputSnapshots、Pipeline、Indexing 写入 TransferOutcome，独立读取后进入 ready_for_review。重试同一决策不得覆盖不同的历史耗时。使用单写入进程，原 retrospective.mjs 含覆盖测试 CSV 的步骤，不能同时运行。
- verify 从原观测读回实际时间，检查观测修订和决策绑定，明确选择结论后才确认 Decision Loop。后续 Scenario 可召回历史。多源冲突、正式设备认证、行驶时长的独立定位核查及生产发布均在本次隔离演练范围外。

联调记录中，原生适配器使用规则样本验证了独立 Scenario、演练批准、现场上报、人工复核接口和后续召回。模型只参与新的建议型比较，不得从模型输出调用批准或执行操作。

## 地图源的隔离升级与验收

开启 `TOC_LAYER_PIPELINE=1`，沿用 Machinery 和 Decision Desk 演练参数。先备份原演练库，在本机恢复为单独的 `toc_layers_v11`，保留原 schema 名。使用该库和独立的 `<schema>-layers` 目录运行 compose.mjs 与 install.mjs --upgrade-layers。升级入口限定本机副本。安装器使用 prepareUpgrade、activateUpgrade 并复查安装幂等性。将输出 release 固定给新网关、Worker、采集、索引和 Web。旧环境保持原配置，可单独回到原入口。

地图的四行分别表示气象实测、降雨临近预报、航空、人员定位的来源批次。单个测站和航班在批次内。map-feed 捕获 InputSnapshot，map-layer-frames 检查主键、来源枚举、状态、合成标记、摘要格式、载荷和行数。索引完成后通过 ReadMapLayers 读回 MapLayerFrame，核实摘要并写入本地发布回执。采集停止时，读取函数按有效期隐藏过期数据。Machinery 状态记录和 Automate 通知依赖新批次和 Worker 推进，不保证采集进程完全停机时也产生来源事件。

在引擎目录运行 `node --import tsx "$TOC_HOME/foundry/workshop/verify-layers.mjs"`，核对当前 release、输入快照标识、构建、索引、四个对象版本与摘要、状态日志、四条通知规则及原任务版本。隔离副本验收保留 v11，实测天气降级后恢复、人员定位过期。自动化只产生站内通知。天气、预报和人员证据变化使旧研判上下文失效，航空只供接驳人员参考。旧 release 的评测不作为新版本结果。

## 3.6.0 沿途降雨与出发窗口

在本机演练复制库 toc_exposure_v11 中执行图层升级，沿用原 schema、独立的工作目录和新的 release。先运行 layer-indexer.mjs --once，核实 verify-layers.mjs 的构建与原任务版本。此功能只在启用 TOC_LAYER_PIPELINE 的演练安装生效。不要把演练凭据或数据库接到正式服务。

AssessShuttleExposure 从任务端点调用 PlanShuttleRoute，再读取同一批 ReadMapLayers。按 OSRM 首选路线长度比例估算经过时刻，每段按不超过 100 米的分段取中点。在相应半小时预报网格计算沿线最高降雨量与有数据的里程占比，不叠加各时段雨量。超出网格、时域或缺测的里程不算作零雨量。估算不含实时车速、积水深度或封路结论。时间排序仍按到达余量。

两个出发窗口共用同一路线和证据。气象、降雨、人员的摘要、状态或版本变化后，在下一次同步取消旧方案的选择和审批入口。有效期取五分钟和可用证据到期时间的较早者。审批时在服务端重新计算并检查路线、历史、证据和快照。航空图层不参与接驳决策。

复验时在隔离副本创建一次规则比较，刷新页面读回原会话的两张方案卡。仅在副本发布带合成标记的修正网格，确认旧方案失效，再比较并核对新的雨量。不得批准、合并 Scenario 或产生现场任务。运行 node --test tests/exposure.test.mjs 覆盖跨时段、缺测、零降雨、超时域和来源变化。
