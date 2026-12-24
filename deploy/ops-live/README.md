# 香港试点同屏总览

在香港 ECS 上，Ops 监听 `127.0.0.1:8000`，原生 OpenTAKServer 的专用地图入口监听 `127.0.0.1:8180`。将 `tak-map.conf` 安装在 Nginx 的 `conf.d` 目录，并将 `embed.js` 与 `embed.css` 安装在 `/opt/golf-ops-live/`。原生界面仍使用 OpenTAKServer 自己的登录与 Socket.IO。

首次连接时，用 SSH 同时转发两个入口。

```sh
ssh -N -L 127.0.0.1:18080:127.0.0.1:8000 \
  -L 127.0.0.1:18081:127.0.0.1:8180 \
  -i ~/.ssh/opentak-hk-ed25519 root@47.242.62.124
```

打开 `http://127.0.0.1:18080/`。Ops 使用试点访问码，地图使用 TAK 账号。地图对当前 PTT 试点活动显示。业务视图可见时通过 SSE 订阅工作区版本，业务事务提交后刷新快照。旧服务继续使用 JSON 长轮询。连接断开约四秒后重试，流读取异常时先回退到快照及 JSON 订阅。代理需禁用响应缓冲，读取超时应大于 20 秒的心跳间隔。在浏览器网络面板中检查 `workspace/changes` 的响应类型为 `text/event-stream`，空闲连接收到心跳后保持打开。最近汇报和回执均来自 Ops API。

地图初始视野由私有入口的 Nginx 替换指定。更新 OpenTAKServer UI 后，检查 `Map-*.js` 仍能匹配该规则，并打开地图确认香港视野。验证时从另一会话提交合成汇报，确认主页面自动收到且保留未提交的草稿。

## 本地打包香港指挥台

仓库内的 Web 页面默认沿用公共 CDN。香港版本使用同源的 Leaflet、HLS 和 LiveKit，避免首次打开指挥台时等待外部脚本。以下命令在仓库根目录执行，只生成本机候选目录，不连接服务器。

```sh
stage=$(mktemp -d)
(cd "$stage" && npm pack --ignore-scripts leaflet@1.9.4 hls.js@1.5.17 livekit-client@2.9.1)
python3 scripts/stage_hk_web.py "$stage" "$stage/web"
```

下载缓存完整时可为 `npm pack` 添加 `--offline`。也可以把已有的三个官方 tgz 放在同一目录，作为脚本的第一个参数。脚本校验三个压缩包的 SHA-256，复制功能代码、图标、运行库和许可证，并将指挥台与台风演练页中的库地址改为 `/static/vendor/`。校验失败不会发布半成品，目标目录已存在时拒绝覆盖。组装候选版本时将整个生成目录作为 Ops 的 `web/`，不要再用仓库里的 HTML 覆盖它。底图和实时数据仍需相应的网络访问。

TAK 地图与管理台使用 `OPS_TAK_MAP_URL`、`OPS_TAK_DASHBOARD_URL` 覆盖默认链接。视频频道优先使用已配置的媒体服务，未配置时可用 `OPS_LIVEKIT_PUBLIC_URL` 指定默认地址。香港 CoT 脚本连接本机 8089，TLS 校验名称须与服务器证书匹配。

## 任务定位演练

任务看板按待接单、执行中、已完成及无法响应分组。定位按钮会返回总览并定位关联车辆或人员。调度员的待处理异常区显示未确认收到的汇报，以及已经确认收到且仍有关联待确认动作的汇报。确认收到只生成回执。资源调整需要另行审阅，提交时会重新校验任务版本、权限和车辆可用性。

香港演练任务按当前车辆资源 ID 和负责人匹配 TAK UID。点击任务默认定位车辆，卡片也提供人员定位。点击地图上带「演练」的标记会打开任务。只有当前账号可见的任务会生成关联标记。点位随原生 TAK Socket.IO 事件更新，超过两分钟的最后已知位置会标为陈旧。

在 ECS 上使用仅能发布到 `Golf Ops HK Demo` 的 CoT 证书，把 `replay-hong-kong.py` 放到 `/opt/golf-ops-live/`。运行下面的命令可以重放合成轨迹。

```sh
sudo python3 /opt/golf-ops-live/replay-hong-kong.py --steps 8
```

更新原生 TAK Web UI 时，需要重新验证地图脚本中的接入点、Socket.IO 兼容回退和点位时间戳。该实例的 PostgreSQL 时区是 Asia/Shanghai，当前版本导出的点位时间带有错误的 Z 后缀，所以私有地图入口提供 480 分钟的偏移。只有演练 UID 使用当前的绑定表。正式车辆和人员的设备绑定需要单独配置。

## 手机 ATAK 气象与航空

S21 和 S26 使用 Google - Hybrid 底图，两个终端账号拥有 `ADS-B` 和 `Golf Ops HK Weather` 的接收权限。ADS-B 沿用香港实例的既有采集频率。飞机标记在两分钟后过期，采集批次之间可能暂时没有飞机图标。

`hk-weather-cot.py` 通过 TLS 把六个香港天文台站点的观测发布到 `Golf Ops HK Weather`。点位以 `HKO WX` 开头，详情显示站点有数据的十分钟风况、十分钟能见度或过去一小时雨量，以及对应的观测时间。超过 45 分钟的观测会被过滤。香港天气网页继续使用独立的气象图层。

服务器的 `golf-hk-weather.timer` 每五分钟运行一次。发布账号只向气象组写入，根用户专用的 `/etc/golf-hk-weather` 保存 TLS 凭据。查看定时器和发布结果时运行 `systemctl list-timers golf-hk-weather.timer` 和 `journalctl -u golf-hk-weather.service`。

## 球员接待

用 `/arrivals?event=golf-hkg-arrivals-demo` 打开香港演练。调度员可从航班到港页带入主航班号和香港服务日期，也可先登记未来航班。接待安排保存后由后台跟踪机场状态。酒店最晚入住时间填写香港本地时间，计算酒店到达范围时加入调度员填写的车程。

正式资料由活动内已绑定的个人账号处理。调度员在「接待人员」登记成员或补发绑定码。接机员和司机以个人绑定码登录，查看本人任务及照片。实际会合、登车、酒店交接和入住依次记录。酒店预订状态由调度员根据已取得的订房确认填写。

公网手机入口沿用 `golf-public-pilot.conf` 的 TLS 9443。在此 server 内将精确路径 `/arrivals` 与前缀 `/static/` 转发至回环 Ops 服务，并在现有 `/api/` 转发内为 `/api/events/{event_id}/arrival-plans/{plan_id}/players/{player_id}/photo` 单独设置 `client_max_body_size 704k`。照片和工作区响应需要保留 `Cache-Control: no-store`。

### 机场动态、Google Maps 和 Uber

到港表、接机监测和单航班查询使用同一香港机场源。接待卡上的地图和 Uber 链接可在不配置 API Key 的环境打开。调度员核对实际允许上落车的点位后，可把两个 WGS84 坐标填入安排。乘客在 Uber App 或网页核对车型、价格与路线后自行确认。[Google Maps 链接](https://developers.google.com/maps/documentation/urls/get-started) · [Uber 跳转文档](https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/introduction)

如需在调度台直接查看 Google 车程，在获授权项目启用 Routes API 和计费，并以 `OPS_GOOGLE_MAPS_API_KEY_FILE` 指向 Ops 服务可读的私有密钥文件。将密钥限制在 Routes API 和服务端出口。查询仅在用户点击后发送，经授权的会合点和酒店地点用于计算，球员姓名、航班和酒店预订资料不传给地图或叫车方。Uber 开发者 Client ID 可由 `OPS_UBER_CLIENT_ID` 配置。[Google Routes API](https://developers.google.com/maps/documentation/routes/get-api-key) · [Uber Riders API 准入](https://developer.uber.com/docs/riders/introduction)

## 频道照片和短影片

升级 Ops 服务后，Android 的工作频道会显示「写消息 → 添加附件」。可拍照、从相册选图，或发送一段不超过 30 秒、16 MiB 的 MP4。附件由 Ops 数据库保存，随数据库一起备份。App 在前台恢复联网后会重试待发送的附件。

在公网手机入口的 TLS server 中，把以下附件规则放进现有的 `location ^~ /api/` 块。这样仅扩大附件路径的请求体上限，现有 API 的认证转发和其余请求体限制仍适用。

```nginx
location ~ "^/api/field/events/[^/]+/channels/group-[0-9a-f]{32}/attachments(?:/[^/]+)?$" {
    client_max_body_size 17m;
    proxy_pass http://127.0.0.1:8000;
}
```

运行 `nginx -t` 后再重载。用两个已绑定、同频道的测试账号发送并打开一张照片和一段短影片，再用其他频道的账号确认附件不可读取。

### 地图指挥台

在 protocolx.mandonothing.com 的 HTTPS 站点内引入 toc-web.locations。入口为 /toc/?view=tactical。保留原有 Passkey 和 Foundry 位置块。给 Ops 设置单独的 OPS_GOOGLE_MAPS_BROWSER_KEY，限制来源为该站点 HTTPS 和 Maps JavaScript API。该浏览器密钥在登录后提供给客户端。不得填入服务端 Routes、Foundry 或其他服务的密钥。路况仅作显示，OSRM 时间不计实时拥堵。

在构建机安装 osmium、Pillow 和 numpy，复用香港路网 PBF 和高程切片，生成本地街道图。示例命令为 `python scripts/build_street_atlas.py data/roads/hk.osm.pbf data/hk-terrain data/atlas /path/to/cjk-font.ttc`。将输出整体挂载到 Ops 的 data/atlas，确认 manifest.json 的摘要与路网和高程一致。底图来自 OpenStreetMap 贡献者（ODbL，https://www.openstreetmap.org/copyright）及香港地政总署。高程着色为示意，网格边缘无数据时不能推断通行情况。生产镜像须包含 toc_web/weather.py。气象经现有香港天文台读取组件获取，仅许可开启的雷达源才会请求。该接口不会写入生产 Foundry。
