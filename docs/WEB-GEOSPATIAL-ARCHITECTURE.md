# TOC Web 地图、地形和即时路线规划

采用 Web 优先的分层架构。调度员在地图上选择接驳起终点，两种视图共享路线和观测。规划服务只返回候选，正式预约、通知或下发仍需单独授权。当前实现基于 #33，不要求合入 #34 或 #35。

## 运行边界

```mermaid
flowchart LR
  TAK[现场观测] --> API[FastAPI 身份与活动校验]
  Air[OpenSky 位置] --> API
  API --> State[浏览器活动与任务状态]
  State --> Map[地图控制器]
  Map --> Planner[路线控制器]
  Planner -->|起终点| API
  API -->|本机查询| OSRM[香港驾驶路网]
  OSRM -->|几何和静态用时| API
  API --> Planner
  Planner --> Map
  Map --> Leaflet[Leaflet 二维]
  Map --> Cesium[CesiumJS WebGL 2]
  DEM[香港网格与全球 DEM] --> Heights[高程采样]
  Heights --> Cesium
  Heights --> Profile[点查和沿线剖面]
  Map -. 人工选择并复核 .-> Review[MDN Scenario 目标接口]
  Review -. 独立授权 .-> Action[业务 Action 与回执]
```

实线是此分支的数据流。虚线是后续业务接线。当前规划结果不会写回任务，也不能替代 Scenario 的审批快照。#35 的合成演练独立运行。

| 组件 | 负责 | 不接管 |
| --- | --- | --- |
| web/app.js 和 tactical-map.js | 角色、活动、任务、图层可见性、显式关闭和切换 | 交通时间推断 |
| web/route-planner.js | 起点、终点、选中路线、重算、取消、有效期 | 交通采集、业务下发 |
| app/route_planner.py | 校验香港坐标，访问固定回环端口，校验 OSRM 响应 | 客户端指定上游地址、外部导航和支付 |
| web/terrain.js | 创建和释放 Cesium 场景、贴地线、标签、相机、雷达和等高线 | 设备绑定、审批、位置真伪 |
| web/elevation.js | 瓦片索引、缓存、Terrarium 解码、网格采样、坡度 | 把渲染夸张值当成测量值 |
| scripts/terrain-bench | WebGPU/WGSL 和 C++/Wasm 对照实验 | 默认页面运行时依赖 |

沿用现有 ES 模块和 FastAPI。引入新的 UI 框架不在本次变更内。模型可协助生成和测试代码，渲染帧和算路请求不依赖模型推理。Metal 由浏览器和系统驱动选择。跨浏览器实现使用 WebGL 2，无法创建场景或丢失上下文时退回 Leaflet。移动端的 WebGPU 支持不能从本机结果推断。

## 路线的状态与接口

1. 选择地图两点，或以已绑定且新鲜的任务位置为起点。跟随依赖现有 taskLocations 映射，目前仅 golf-demo 演练设备具备绑定。人员的位置不能视为车辆位置。
2. 向 `POST /api/events/{event_id}/routes` 发送 `origin` 和 `destination`。每项均为命名的 latitude、longitude。服务端复用活动身份与调度员权限校验，超时 4 秒，禁用重定向和 HTTP 代理。没有本机服务时返回 503。
3. 路网使用驾驶配置，允许在 300 米内匹配道路。请求最多展示三条候选。GeoJSON 使用经度、纬度，进入前端后转换为纬度、经度。显示距离、用时、计算时间和数据来源。返回的时间是驾驶估算，不包含会合、候车、事故、天气或实时车速。
4. 新起终点、跟随位置变化、手动重算及五分钟有效期届满会触发新请求。先撤下旧结果和剖面，再发送查询。旧响应即便迟到也不能覆盖新路线。活动、角色或设备变化、定位过期、网络错误都不沿用旧指引。手选两点不会移动车队。
5. 路线跟随当前地图刷新周期，后台标签页可能暂停。正式上线前应按定位精度加上防抖、偏航距离和持续时间阈值。过期判定不能等到下一次业务 Action。

### 实时路况扩展

在服务端分离道路拓扑、路段状态和候选结果。接入获授权的车速和封闭数据后，以有向道路段 ID、方向、有效区间及来源版本匹配，形成独立权重快照。仅有地图交通贴图时保持 `traffic=false`。真实路况查询须附带路网版本、交通快照、覆盖率、来源时间和失效时间。

当封闭路段命中候选，先把候选及所有派生 ETA 标为待复核，再安排重算。覆盖不足时显示未知或静态参考。通过 MDN 审批的建议应绑定任务版本、车辆、路网、交通快照和路线摘要。审批后条件变化需重新审阅。执行中的变更只能提出调整或停止请求。已完成行程保留原证据。

## 地形与高度约定

香港地政总署 [5 米 DTM](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-5m-grid-dtm) 使用 [香港 1980 方格网与 HKPD](https://www.landsd.gov.hk/en/spatial-data/open-data/kf_dtm.html)。离线将 EPSG:2326 转成 EPSG:3857 的 XYZ 瓦片，垂直基准保留 HKPD。原始网格标称精度约 ±5 米，桥梁和植被可能影响读数。5 米表示原始网格间距。首轮数据文件 SHA-256 为 `785718f462ae6de3c9e1fed2bf9fe5affe1c1d739c0a969fd62cf3680b4b33ab`。

区域外或香港零值边缘回退到 [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)，保留[地形来源署名](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)。极区超出 Web Mercator 范围。全球瓦片和香港网格没有统一垂直基准，跨来源剖面只作示意。显示网格按相机分级采样，最高 128 份解码瓦片约 32 MiB，不包含 GPU 资源。失源时部分区域会用零高度占位并告警，点查失败不输出虚构海拔。坡度取四邻域中心差分，邻域缺失或跨基准时显示未知。沿线剖面按距离等分取 65 点，不代表桥面、地下隧道或道路纵坡。禁止据此判断通行安全。

航空器几何高度和气压高度分开。仅将几何高度用于离地显示，缺少几何高度时标为平面位置。高度叠加只作态势参考，不用于计算净空。卫星影像、全球 DEM、雷达及可选 CDN 会向各自提供商暴露访问的区域和网络元数据。受限环境应部署内部瓦片和静态资源镜像，禁用外部图层。OSRM 默认日志含端点坐标，试点前需禁用请求日志或完成脱敏及保留策略。

## 性能决策和复验

在 Apple M3、Chrome 158 上，对香港瓦片 15/26771/14290 的 256×256 格网计算中心差分平方和。预热 5 次，测试 100 次并逐点比对。GPU 包括上传和读回，Wasm 包括内存复制，均排除初始化和瓦片下载。

| 计算路径 | 中位数 | P95 |
| --- | ---: | ---: |
| JavaScript | 0.1 ms | 0.2 ms |
| C++ → Wasm | 低于计时分辨率 | 0.1 ms |
| WebGPU / WGSL | 0.5 ms | 0.8 ms |

单张瓦片保留 JavaScript。若批量解码造成主线程卡顿，先用 Worker 和可转移的 ArrayBuffer 隔离，再评估 Wasm。WebGPU 适合结果直接供后续 GPU 绘制的负载。引入第二绘制通道前必须验证相机矩阵、深度遮挡、设备丢失及 CPU 回退。Cesium 和 WebGPU 不假定可共享深度缓冲。

香港机场到尖沙咀示例在本机 API 预热后串行测量 20 次，中位 52.6 ms，P95 84.5 ms。样例 32,335.2 米、1,814 秒、859 个点。路网来自 [Geofabrik 香港](https://download.geofabrik.de/asia/china/hong-kong.html)，快照时间 2026-12-12 21:21:21 UTC，© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。单机结果不构成并发承诺。渲染采用按需刷新，30 fps 是上限。尚需测量冷启动首屏、持续交互帧时、显存、弱网与多终端。

## 本地运行

在仓库根目录执行，使用已有应用 Python 环境。瓦片、道路文件和引擎包放在忽略的 data 下，容器部署需另行挂载。切换数据前保留旧目录，重启后刷新浏览器。

```sh
mkdir -p data
curl -fLsS https://www.landsd.gov.hk/landsd_psi_data/SMO/data/Whole_HK_DTM_5m.zip -o data/hk.zip
uv run --with rasterio --with pillow --with numpy scripts/build_hk_terrain.py data/hk.zip data/hk-terrain
scripts/prepare_hk_routes.sh
OPS_HK_OSRM_PORT=15051 python run.py --port 8396
```

可在 data/cesium-1.130.0 提供 Cesium npm 包内 Build/Cesium 的完整文件及许可证。未提供时按需加载固定版本 CDN。可在已有数据目录上直接启动应用，OSRM 必须在同一网络命名空间的回环接口运行。不要把路网端口暴露到公网。停止本次命名容器使用 `docker stop toc-hk-routes`，关闭应用中的路线服务移除 OPS_HK_OSRM_PORT 并重启。原有 Google 车程接口继续独立使用。

- `python3 scripts/check_terrain.py 8396` 验证真实三维、路线、剖面、故障降级和活动切换，需 Chrome、Playwright、香港网格、路网及外部底图。
- `python3 scripts/check_command_map.py 8396` 验证原有工作区，使用空白演练库。
- `CXX=/opt/homebrew/opt/llvm/bin/clang++ python3 scripts/terrain-bench/run.py 8396` 要求 LLVM 和 wasm-ld，WebGPU 不支持时仅比较 CPU 路径。
