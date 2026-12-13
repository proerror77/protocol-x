# 独立 TOC Web 指挥席

香港接驳隔离演练的入口为 http://127.0.0.1:8456/ 。浏览器直接打开全屏地图。指挥席可折叠侧栏，查看任务、比较路线、切换图层、检查现场证据和复盘决策。窄屏以地图优先，详情从底部展开。

## 职责与边界

```mermaid
flowchart LR
  Admin[Workshop 管理与构建] -.配置.-> F[MDN Foundry · TocOperations]
  F -->|授权对象查询| B[TOC Web 本机只读适配层]
  B --> D[TOC Web · Cesium 三维与 Leaflet 二维]
  D -->|路线预览| B
  B -->|香港路网| R[本地 OSRM]
  P[Operator · Protocol X] -->|隔离演练 API 记录设备回执与接单| F
  A[Operator · ATAK] -.可选现场互通.-> O[OpenTAKServer]
  O -.CoT.-> C[独立 TAK 连接器]
  C -->|演练活动内入站位置| B
  S[OpenSky 可选航空观测] --> B
```

- MDN Foundry 维护任务、人员关联、信息需求和决策记录。Apollo 管理安装与版本。Workshop 不承载指挥席，浏览器无需登录 Workshop 或加载它的页面。
- 本服务只读已安装的香港合成演练。服务端固定访问本机 18480 的 TocOperations，在查询前后核对安装版本。只按 hk-exercise 和引用关系读对象，超出首批容量拒绝返回。多次查询没有事务快照保证。开发令牌仅用于本机单人演练，生产需要逐用户授权。
- 现场页将设备收到、人员接单分别呈现。TAK 仅接受该活动连接器的 inbound_cot / friendly_pli。配置状态不证明服务器在线。未关联位置单独标记，不能证明司机到场。无效时间、过期和同刻坐标冲突不会显示为有效位置。断开 Foundry 会清空任务、位置与路线。约每 10 秒同步，每秒检查时效。
- 时间轴只看单个事件，隐藏当前站点、路线和现场位置。返回当前后按任务重新规划。路线为本机 OSRM 候选，五分钟后重算，无实时拥堵。手动选点不改任务。演练界面不提供下发、接管、外发 CoT 或写入审批的入口。
- 地图瓦片按视区请求。Esri 影像和 Mapzen 全球高程涉及外部网络，香港本地 DTM 为静态地形。OpenSky 需另行启用，公开航空观测与合成任务分层展示。受限环境请先配置内部地图源。

## 本机复验

先按 [地形与香港路网](WEB-GEOSPATIAL-ARCHITECTURE.md#本地运行) 准备数据及本地 OSRM。指定的 TOC_GEODATA 下放置 hk-terrain 和 cesium-1.130.0（目录内直接包含 Cesium.js、Widgets、Workers 等）。未准备三维引擎会回到二维。Leaflet 文件放在当前工作树的 data/package/dist。

```sh
python -m pip install -r requirements-dev.txt
mkdir -p data
(cd data && npm pack leaflet@1.9.4 --silent && tar -xzf leaflet-1.9.4.tgz package/dist package/LICENSE)
export TOC_GEODATA="$PWD/data" OPS_HK_OSRM_PORT=15051
# 仅在已有同活动的隔离连接器时设置
export TOC_EXERCISE_TAK_PORT=8436
# 由隔离环境注入 EIGOS_DEV_TOKEN 和预先核准的 TOC_EXERCISE_RELEASE
python -m toc_web.server
```

环境依赖为已安装的 Foundry 演练包及其样本任务。保持 OPS_OPENSKY_EVENT_ID 未设置即可关闭航空读取。获准使用外部 API 后可设为 hk-exercise，再从图层勾选。TAK 端口仅用于已授权的本机只读连接器，不转发 Foundry 凭证。

```sh
python -m unittest discover -s tests -p test_toc_web.py
node --test tests/*.test.mjs
# 已安装 Playwright 和 Chrome，且演练含设备回执、接单与复盘时
python scripts/check_toc_web.py
```

浏览器验收访问真实本机 Foundry 和路网，模拟一条短效 TAK 位置、一次查询中断及三维加载失败。该测试无法证明 ATAK 真机互通、实况调度或生产运行质量。

## 三人交接与通信模式

默认 8456 仍为只读。另开一个环境，按 [配套 Foundry 与 Android 演练 PR](https://github.com/proerror77/protocol-x/pull/40) 的说明在 18490 安装及启动带交接动作的网关。向本机指挥席进程提供同一隔离网关的 EIGOS_DEV_TOKEN 和核准的 TOC_EXERCISE_RELEASE。不要沿用其他演练的网关令牌。运行以下命令。

```sh
TOC_HANDOFF_DRILL=1 python -m toc_web.server
# 在另一个终端运行可选的合成验收，会变更演练任务
python scripts/check_command.py
```

在 http://127.0.0.1:8457/ 打开人员通信，选中呼号，点击「打开现场端」启动模拟终端。可以同时打开三个现场页面。向候选人发消息，确认可用后请求交接。原司机可在现场页面或 HK-01 的独立手机测试包里确认已经停止。新司机确认收到后再接单。指挥席可在释放前撤回。原司机无法联系时交接保持待确认，需人工核实。不能据此认定现场已停止。每次变更使用当时所见任务版本。历史事件视图关闭通信与改派入口。

此模式只用于受信本机用户，模拟角色通过 URL 选择，不能用作生产身份认证。人员列表表示演练成员，未核实在线状态或排班。模拟器和手机使用独立端点。文字记录写入该任务相关的 ChannelMessage，浏览器展示最近 100 条，适合短时单任务演练。HK-01 的独立 Android 测试端需要对应的 18491 服务与独立测试绑定。手机刷新获取任务变更。

两端浏览器在同一司机会话点击「接听」后，按住对讲按钮讲话。切换对象后须重新接听。使用本机 LiveKit，单次最长 30 秒。浏览器通过合成音源验收，尚未验收 Android 真机双向音频或 ATAK。外部通信、跨席位身份授权、多任务资源冲突、失联后的强制接管均未启用。

## 街道与路线变更

使用 Esri 街道图或卫星影像，二维和三维保持相同选择。路线面板的「添加途经点」可在原任务起终点之间指定一处道路，二维图可拖动「经」调整位置。OSRM 返回吸附道路、道路名及实际路线。橙色表示原路线，蓝色表示街道图上的新路线，卫星图以青色显示新路线。差异按原任务首次计算结果展示，包含距离、预计耗时和道路名称的增减。名称比较无法识别同名道路内的细微变化，请同时查看线形。点击「恢复原路线」撤销预览。预览不修改任务，不向现场发送。可运行 python scripts/check_street_routes.py 检查。

## 复用 Protocol X 对讲

演练使用项目已有 LiveKitPilot 和 PushToTalkFloor。Web 与原版 OpsClient 使用相同的频道入会和申请、续租、释放接口。本机演练限定三个合成频道，浏览器角色仅限受信本机。生产身份、成员授权及设备吊销仍由原版 field_media 服务负责。TOC_LK_OPERATOR 可选，设置时只允许原版客户端协议测试访问 driver-01。无凭据时不会启用该入口。不要复用生产密钥。

在本机演练环境中先准备以下依赖，再按上文启动 8457。所有端口只绑定回环。测试结束时使用 docker stop toc-command-lk 停止本次容器。

```sh
python -m pip install -r requirements-pilot.txt
mkdir -p data/livekit
(cd data && npm pack livekit-client@2.9.1 --silent && tar -xzf livekit-client-2.9.1.tgz --strip-components=1 -C livekit package/dist/livekit-client.umd.js package/LICENSE)
export TOC_LK_KEY="$(openssl rand -hex 12)" TOC_LK_SECRET="$(openssl rand -hex 32)"
export TOC_LK_OPERATOR="$(openssl rand -hex 32)"
LIVEKIT_KEYS="$TOC_LK_KEY: $TOC_LK_SECRET" docker run --name toc-command-lk --rm -d \
  -p 127.0.0.1:17880:17880 -p 127.0.0.1:17881:17881 -p 127.0.0.1:17882:17882/udp \
  -e LIVEKIT_KEYS -v "$PWD/deploy/ptt/livekit-toc-loopback.yaml:/etc/livekit.yaml:ro" \
  livekit/livekit-server:v1.13.0 --config /etc/livekit.yaml
```

## Foundry 任务路线与 AIP 评测

本机入口 http://127.0.0.1:8458/ 对应独立的合成演练。使用配套 #40 的路线审阅环境与 18493 网关。先设置前文地图、演练和可选语音配置，再注入本次安装的 EIGOS_DEV_TOKEN 与 TOC_EXERCISE_RELEASE。在同一配置下运行以下命令。

```sh
export TOC_HANDOFF_DRILL=1 TOC_ROUTE_REVIEW=1
python -m toc_web.server
```

- 任务路线以 TransferLeg 引用和版本请求 PlanShuttleRoute。客户端只能建议途经点，任务起终点由服务端读取。自由选取的其他起终点走本机预览，不能提交审阅。
- 选择「路线」后提交，另一窗口打开「待审阅」并查看已保存的线形、途经道路、里程与用时，再决定批准或驳回。重复提交同一个请求只读回已保存记录。指挥席约四秒轮询，倒计时每秒检查。换人或有效期结束后需要重新审阅。时间轴保留历史。批准仅代表演练决策，未下发到手机。
- 「评测」按当前 Foundry 安装版本读取 MDN Agents 的历史回放。页面校验任务、数据集、Agent 版本和 Evolve 关联。切换安装、缺少运行记录或评测服务离线时显示缺口。

### 本机评测

在单独的空目录中运行 MDN-Agents 0.3.0 的隔离 API，提供该版本的 config 目录。使用只含回环绑定、独立临时管理员令牌和内存存储设置的环境。不要给评测服务传递外部模型、正式数据库或其他客户凭证。评测入口固定为 127.0.0.1:18798。本地测试使用 MDN_AGENTS_ALLOW_IN_MEMORY_STORE=1 和 MDN_AGENTS_INSECURE_DEV_AUTH=true。临时站点重启后须重新生成评测数据。

在 8458 的 Web 服务环境中设置 TOC_REPLAY_READER 为隔离站点的 API 令牌，服务仅读取匹配的运行结果。不要使用正式站点的密码或密钥。评测脚本使用隔离站点的 MDN_AGENTS_DEV_ADMIN_TOKEN。在 Web 工程根目录运行以下命令，测试会写入演练方案、临时申请及撤回交接，并创建评测用 Agent、数据集、运行及 Evolve 记录。

```sh
python scripts/check_route_review.py --evaluate
```

测试从无有效批准路线、无待审方案、已接单的演练任务起步。省略 --evaluate 可只测试 Foundry 审阅。回放输入是本次 ReadShuttleRouteBoard 的五个实测状态。脚本对照预先定义的期望状态运行 trajectory_replay，并以满分为通过条件。Evolve 使用 deterministic 合成器，仅执行一轮。未启动模型推理、常驻推理 Worker 或自动发布。该测试度量状态判断，无法证明大模型路线推荐质量、实际路况或现场任务结果。

## 流程监控

在 8458 模式使用配套 #40 的 Machinery 专用合成安装。按后端 docs/TOC-FOUNDRY-ACCEPTANCE.md 启动独占的 18494 网关和扫描 Worker。Web 服务使用同一 TOC_MACHINERY=1、TOC_MACH_SESSION、TOC_MACH_STATUS、TOC_EXERCISE_RELEASE 与网关令牌。TOC_REPLAY_READER 仅绑定隔离 Agents 站点。不要把管理员凭据放到浏览器或 URL 中。

选择地图左侧「流程」或任务页「查看流程与等待时间」。页面读取接驳、交接及最近路线的已提交轨迹，时间窗为七天。已批准但失效的方案保留原审阅状态并注明失效。面板显示原生流程目录、候选操作、规则、站内通知、扫描状态以及原会话的任务变更回执。只有匹配发布版本、会话及任务订阅且不超过 15 秒的 Worker 心跳才显示扫描中。数据库游标推进不代表 Agent 已收到事件。

Web 通过 machinery_next_actions 获取任务与路线候选，服务端按原始对象和必填参数校验后才提交 Action。流程页通过 machinery_replan_changes 重读依赖对象候选，并使用 machinery_analysis、process_status、machinery_processes 和 machinery_rule_bindings 核对。候选可能需要额外授权或输入，未开放的完成和取消操作只展示。不能直接把收到消息视作现场停止或接单。

按顺序运行以下验证。第一项为合成数据生成评测，第二项使用二维降级模式、独立浏览器角色和合成音频测试交接、话权和会话回执。最后按后端文档验证原会话事件。两项均会改变演练任务版本，不能对生产数据运行。

```sh
python scripts/check_route_review.py --evaluate
python scripts/check_command.py --machinery
```

## 研判、审批与现场反馈

沿用 8458 Machinery 隔离环境。TOC_HOME 指向配套 #40 的工程根，ENGINE 指向具有项目依赖的 MDN Foundry 根目录。启动前设置 TOC_DECISION_DESK=1。服务通过固定 Node 适配器访问该合成安装。它需要 DATABASE_URL、EIGOS_PG_SCHEMA、EIGOS_SOLUTION_MANIFEST、TOC_EXERCISE_RELEASE 和三人演练的开关。禁止接入生产数据、正式外发服务或共享身份环境。为决策记录另行提供隔离 Agents 会话令牌 TOC_REPLAY_READER，此模式需要在本机原会话追加工具结果及读回权限。不要给浏览器提供令牌。

- 地图左侧「研判」可输入就绪、最晚到达和额外集合时间，单位为分钟。选择「规则比较」只使用本机数据。方案仅调整时间，使用同一路网估时，不含实时拥堵。与地图中的途经点改线审批相互独立。
- 「模型研判」需先获准使用既有服务，再由服务端设置 TOC_SYNTHETIC_ADVISORY=1 与 TOC_MODEL_KEY。适配器只连接本机 8317 已配置的 deepseek/deepseek-v4-flash。外发内容限定为固定说明、预计行驶时间、历史延误预留、未核实信息数量、两项方案各自的额外等候和剩余时间。不发送人员、位置、任务标识、聊天内容或自由输入。模型没有工具，不能批准、调度或直接写入业务对象。无有效模型响应时只显示规则结论。
- 每次比较将受控工具结果关联到原 MDN Agents 会话，读回配对事件并校验签名。由 MDN Agents 隔离执行会话发起研判，TOC 适配器限制外发字段并回读原会话证据。浏览器仅将该事件 ID 存入当前标签页会话存储。关闭临时 Agents 进程可能失去历史证据，缺少证据将阻止批准。
- 两项选择默认均未选中。不可行、过期、换人、任务版本或关键证据变化均阻止批准。值班员必须选中具体快照，输入理由并确认。只有本机演练任务会变更，原路线需要按新版本重新审阅。
- 已批准的演练任务由当前接单人在「人员通信 → 打开现场端」提交合成耗时，指挥席在「研判」明确复核后，到「复盘」查看时间偏差、结论及可用的原始研判证据。旧回报不推进新任务，报告耗时不代替任务完成确认。
- 运行 `python3 scripts/check_decision_desk.py` 检查双快照、会话回读和不执行约束。加 --model 会调用上述外部模型，仅在获得授权时启用。两种检查均不会点击批准。

## 地图叠加与人员交互

打开地图「图层」或顶部图层计数。左侧面板覆盖人员列表，右侧任务或研判保持原上下文。街道和卫星影像二选一，卫星视图可叠加道路注记。人员、站点、线路、气象、航空和已获授权的雷达各自开关、调整不透明度。二维和三维共用设置，只在浏览器保存显示偏好。历史事件不携带当前图层。公开底图与雷达瓦片按视区请求。受限场地应先配置内网图源。

- 香港天文台温度及过去一小时雨量按站点匹配。圆点代表实测站，不推断无人覆盖区域。点选查看具体时间。数据来自[香港天文台](https://www.hko.gov.hk/tc/cis/stn.htm)及[开放数据](https://data.gov.hk/en-data/dataset/hk-hko-rss-rainfall-in-the-past-hour)。
- 仅当安装具备相应用途许可时启用 TOC_RAINVIEWER=1 或 OPS_OPENSKY_EVENT_ID=hk-exercise。见 [RainViewer API](https://www.rainviewer.com/api.html) 与 [OpenSky 使用条款](https://opensky-network.org/about/terms-of-use)。TOC_DEMO_AIR=1 在未设置 OpenSky 活动时显示明确标记的静态飞机演练点，真实接口失败不切换到演练点。
- 在「现场」载入演练人员。三条固定 CoT 通过 Protocol X 解析、核对身份、记录并从 Foundry 读回，有效期 15 分钟。演练不会连接真机或向 TAK 发送内容。点呼号切到对应会话，人员面板可反向定位。地图点击不能充当发消息或交接确认。仅关联最近 100 条观测，过期和冲突位置不显示。
- 三维地图右下使用箭头、俯仰、旋转拖动及朝北复位。Google Maps 路线链接只在点击后携带起终点和可选途经点。可选 TOC_GOOGLE_EMBED_KEY 必须是受来源和 Maps Embed API 限制的浏览器密钥，禁止填写后台 Routes 密钥。Google 为独立参考视图，不叠加内部人员数据。

## 同源构建与原生研判

在 Web 分支仓库执行以下命令。输出须为新目录。两个 Git 提交用临时树组合，不更新任何分支。stack.json 记录 Web、Solution、Foundry 和 Agents 的精确来源。包含 Web 服务、领域包、入口及测试。已安装的数据库、引擎、地形和模型服务仍需各自部署。

```sh
python3.12 scripts/toc_stack.py assemble --output /path/to/new-candidate
cd /path/to/new-candidate
# 按前述说明将当前专用安装的 data/workshop、data/package、data/livekit、data/route-evaluation.json 挂载到 data/。
# 由环境提供原有隔离配置和凭据。TOC_AGENTS_HOME 指向包含 site-manifest.json、config 与 bin/mdn-agents-api 的安装目录。
python3.12 scripts/toc_stack.py doctor
```

在新候选目录使用 gateway、worker、web 子命令分别启动本机进程，不得同时运行两个扫描 Worker。已安装的活动包不能直接替换。doctor 读取已运行的网关、Agents 和指挥席，并验证发布版本、订阅及心跳。

研判支持中文接驳时间输入、相对修改和基于已读回证据的追问。默认快捷方案和回车走本机规则。「Agent 对话」开启时，新比较使用原生 MDN Agents Session Loop。每次在临时目录启动与证据服务同版本的独立执行进程，使用独立的一次性本机凭据，仅处理一个无工具任务。通过本机回调校验 Session 输入，外部模型始终只接收明确筛选的数值字段。完成后核对 job、版本、llm.response 和 agent.final，再把结果绑定到原 Machinery 会话。短期执行进程结束后仅保留签名回执，不能充当长期推理 Worker。没有模型结果时只显示规则结论，审批仍需用户另行选择与确认。

浏览器复验使用 scripts/check_interactions.py 和 scripts/check_map_layers.py。后者需要有效演练定位、气象观测和合成航空图层，前者主动刷新一次演练定位。脚本不点击批准或发出任务。

## Foundry 地图发布模式

先按 TOC-FOUNDRY-ACCEPTANCE.md 在隔离副本安装图层版本，组装时使用脚本固定的配套提交。保留既有演练环境变量，指向副本、独立心跳文件和升级返回的 release。设置 `TOC_LAYER_PIPELINE=1` 与 `TOC_DEMO_AIR=1`。在组装目录分别运行 `python scripts/toc_stack.py ROLE`，依次启动 gateway（本机 18495）、worker、collect、index 和 web（本机 8458），首批发布后运行 doctor。采集与发布共用 data/workshop 下的 `<schema>-layers` 目录，脚本自动设置 TOC_LAYER_INPUT。每个角色仅运行一个实例。旧版环境保持关闭图层开关并使用原网关。

采集进程按 20 秒周期检查变化，来源自身有缓存和限速。香港天文台[降雨临近预报](https://data.gov.hk/en-data/dataset/hk-hko-rss-gridded-rainfall-nowcast-in-hong-kong)按四个半小时窗口显示。沿线最高雨量与覆盖率由客户端对路线采样，缺测点不计作零雨量。这是预报可视化，未作为自动改道规则。天气实测、降雨预报、航空与定位均通过 ReadMapLayers 发布。航空和人员在本次验收使用合成点。街道瓦片、地形和 Google 跳转仍为地图展示功能。

在图层面板打开“来源与治理”，核对 /api/layer-evidence 和 /api/situation 的 runId。构建或摘要不一致时隐藏未核实数据，不直连来源兜底。CoT 演练写入与图上可见之间有采集和索引延迟。可用 scripts/check_interactions.py 验证隔离 CoT、旋转、选人和无批准的方案比较，用 scripts/check_map_layers.py 验证叠加与历史隔离，用 scripts/check_nowcast.py 验证实际预报和浏览器内合成降雨。旧版本的路线评测需单独重新验收。
