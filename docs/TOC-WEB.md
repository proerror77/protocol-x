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
