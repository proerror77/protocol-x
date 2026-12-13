import { elevationSource } from './elevation.js';

let ready;
async function resources() {
  const config = await fetch('/terrain/config').then(r => r.json());
  const base = config.localEngine ? '/terrain/cesium/' :
    'https://cdn.jsdelivr.net/npm/cesium@1.130.0/Build/Cesium/';
  if (!window.Cesium) {
    window.CESIUM_BASE_URL = base;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = base + 'Widgets/widgets.css';
    document.head.append(link);
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.onload = resolve;
      script.onerror = reject;
      script.src = base + 'Cesium.js';
      document.head.append(script);
    });
  }
  const hk = config.hk ? await fetch('/terrain/hk/index.json').then(r => r.json()).catch(() => ({})) : {};
  return { C: window.Cesium, hk };
}

const imagery = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const streetMap = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
export const streetCredit = '© Esri, HERE, Garmin, OpenStreetMap contributors';
const gray = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const credit = '© Esri, Maxar, Earthstar Geographics, GIS User Community';

export async function openTerrain(host, { center, zoom, signal, onError, onPick, onSelect, onReady, street=false }) {
  ready ??= resources().catch(e => { ready = null; throw e; });
  const { C, hk } = await ready;
  signal.throwIfAborted();
  host.innerHTML = `
    <div class="terrain-globe"></div>
    <div class="terrain-tools">
      <button data-tool="peak">大帽山</button><button data-tool="north">朝北</button>
      <button data-tool="base">灰阶</button><button data-tool="contours" aria-pressed="false">等高线</button>
      <button data-tool="profile" aria-pressed="false">剖面</button>
      <button data-tool="road" hidden>沿线高程</button>
      <button data-tool="relief">地形 ×1</button>
    </div>
    <div class="terrain-info">
      <small data-info="loading">正在加载卫星影像与地形…</small>
      <strong data-info="reading">点击地面查询高程 · 按住 Ctrl 拖动旋转</strong>
      <canvas width="480" height="108" hidden></canvas>
      <small data-info="details"></small><small data-info="warning" role="status"></small>
    </div>`;
  const globe = host.querySelector('.terrain-globe');
  const info = name => host.querySelector('[data-info=' + name + ']');
  const tool = name => host.querySelector('[data-tool=' + name + ']');
  const chart = host.querySelector('.terrain-info canvas');
  const warn = message => { if (!signal.aborted) info('warning').textContent = message; };
  const heights = elevationSource(hk, signal, warn);
  if (!hk.tiles) warn('使用全球高程 · 未加载香港本地网格');
  const provider = new C.CustomHeightmapTerrainProvider({
    tilingScheme: new C.WebMercatorTilingScheme(), width: 65, height: 65,
    callback: heights.mesh,
    credit: new C.Credit('<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain · Mapzen</a>' +
      (hk.tiles ? ' · <a href="https://www.landsd.gov.hk/en/spatial-data/open-data.html">© 香港地政总署</a>' : ''), true),
  });
  const widget = new C.CesiumWidget(globe, {
    terrainProvider: provider, baseLayer: false, requestRenderMode: true,
    maximumRenderTimeChange: Infinity, showRenderLoopErrors: false,
    skyBox: false, skyAtmosphere: false, msaaSamples: 1, targetFrameRate: 30,
  });
  const scene = widget.scene;
  const camera = scene.camera;
  scene.globe.tileLoadProgressEvent.addEventListener(count => {
    if (!signal.aborted && count===0 && scene.globe.tilesLoaded) onReady?.();
    if (!signal.aborted) info('loading').textContent = count ? '地形与影像加载中 · ' + count : '';
  });
  scene.globe.maximumScreenSpaceError = 3;
  scene.globe.baseColor = C.Color.fromCssColorString('#334e58');
  scene.globe.depthTestAgainstTerrain = true;
  scene.backgroundColor = C.Color.fromCssColorString('#0b1924');
  scene.screenSpaceCameraController.minimumZoomDistance = 120;
  scene.renderError.addEventListener((_, e) => { if (!signal.aborted) { console.error('Cesium render', e.stack || e); onError(); } });
  scene.canvas.addEventListener('webglcontextlost', onError, { signal });
  const resize = new ResizeObserver(() => {
    if (!signal.aborted) { widget.resize(); scene.requestRender(); }
  });
  resize.observe(globe);
  signal.addEventListener('abort', () => {
    resize.disconnect();
    if (!widget.isDestroyed()) widget.destroy();
    host.replaceChildren();
  }, { once: true });
  const layers = scene.imageryLayers;
  let base, radar, lastRadar, satellite = true;
  function setStreet(value) {
    if (value===street) return;
    street=value;
    setBase();
    scene.requestRender();
  }
  function setBase() {
    if (base) layers.remove(base);
    const tiles = new C.UrlTemplateImageryProvider({ url: street ? streetMap : satellite ? imagery : gray,
      maximumLevel: street || satellite ? 18 : 16, credit:street ? streetCredit : credit });
    tiles.errorEvent.addEventListener(() => warn('部分底图未加载 · 高程单独读取'));
    base = layers.addImageryProvider(tiles, 0);
    tool('base').hidden=street;
    tool('base').textContent = satellite ? '灰阶' : '卫星';
  }
  setBase();
  const labels = scene.primitives.add(new C.LabelCollection({scene}));
  const paths = scene.groundPrimitives.add(new C.PrimitiveCollection());
  const routeLabels = scene.primitives.add(new C.LabelCollection({scene}));
  const road = scene.groundPrimitives.add(new C.PrimitiveCollection());
  function groundLine(collection, positions, color, width) {
    if (positions.length < 2) return;
    if (!C.GroundPolylinePrimitive.isSupported(scene)) {
      warn('设备不支持贴地线，请返回二维查看路线');
      return;
    }
    const geometry = new C.GroundPolylineGeometry({
      positions: positions.map(([lat,lon]) => C.Cartesian3.fromDegrees(lon,lat)), width,
    });
    collection.add(new C.GroundPolylinePrimitive({
      geometryInstances: new C.GeometryInstance({ geometry }),
      appearance: new C.PolylineMaterialAppearance({
        material: C.Material.fromType('Color', { color: C.Color.fromCssColorString(color) }),
      }),
    }));
  }
  let currentLine;
  function setRoute({ origin, destination, line, original, via }) {
    if (currentLine) {
      reading++;
      chart.hidden = true;
      info('reading').textContent = '路线已更新 · 可重新采样';
      info('details').textContent = '';
    }
    currentLine = line;
    tool('road').hidden = !line;
    road.removeAll();
    routeLabels.removeAll();
    if (original) groundLine(road, original, '#ed6928', 8);
    if (line) groundLine(road, line, street ? '#1455da' : '#59ffe3', 5);
    for (const [point, text] of [[origin,'A'], [via,'经'], [destination,'B']]) {
      if (point) routeLabels.add({ text, position: C.Cartesian3.fromDegrees(point[1],point[0]),
        heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Infinity,
        fillColor: C.Color.GOLD, font: 'bold 18px sans-serif', showBackground: true });
    }
    scene.requestRender();
  }
  function fit(line) {
    const sphere = C.BoundingSphere.fromPoints(line.map(([lat,lon]) => C.Cartesian3.fromDegrees(lon,lat)));
    const portrait = Math.max(1, globe.clientHeight / Math.max(1, globe.clientWidth));
    camera.viewBoundingSphere(sphere, new C.HeadingPitchRange(0,-1.05,Math.max(1800, sphere.radius*3*portrait)));
    camera.lookAtTransform(C.Matrix4.IDENTITY);
    scene.requestRender();
  }
  let signature = '';
  function update({ items = [], routes = [], radarUrl = '' }) {
    if (signal.aborted) return;
    if (lastRadar !== radarUrl) {
      lastRadar = radarUrl;
      if (radar) layers.remove(radar);
      radar = null;
      if (radarUrl) {
        radar = layers.addImageryProvider(new C.UrlTemplateImageryProvider({
          url: radarUrl, maximumLevel: 7, credit: 'RainViewer' }));
        radar.alpha = 0.45;
      }
    }
    const key = JSON.stringify([items, routes]);
    if (key === signature) return;
    signature = key;
    labels.removeAll();
    paths.removeAll();
    for (const item of items) {
      const { latitude, longitude, geometric_altitude: altitude } = item;
      const airborne = item.observed && !item.ground;
      const elevated = airborne && Number.isFinite(altitude);
      const position = C.Cartesian3.fromDegrees(longitude, latitude, elevated ? altitude : 0);
      const color = C.Color.fromCssColorString(item.color || '#8ae9ff');
      const heightReference = elevated ? C.HeightReference.NONE : C.HeightReference.CLAMP_TO_GROUND;
      const id = { item };
      const suffix = elevated ? ' · ' + Math.round(altitude) + ' m' : airborne ? ' · 平面位置' : '';
      labels.add({ id, position, heightReference, text: (airborne ? '✈ ' : '● ') + item.callsign + suffix,
        font: '14px sans-serif', fillColor: color, showBackground: true, pixelOffset: new C.Cartesian2(0,-14),
        disableDepthTestDistance: Infinity });
    }
    for (const route of routes) groundLine(paths, route.positions, route.color, 3);
    scene.requestRender();
  }

  function focus(lat, lon, level = 12) {
    const range = Math.max(1300, Math.min(15000000, 54000 * 2 ** (11-level)));
    camera.lookAt(C.Cartesian3.fromDegrees(lon, lat), new C.HeadingPitchRange(0, C.Math.toRadians(-42), range));
    camera.lookAtTransform(C.Matrix4.IDENTITY);
    scene.requestRender();
  }
  function pick(pixel) {
    const ray = camera.getPickRay(pixel);
    const hit = ray && scene.globe.pick(ray, scene);
    if (!hit) return null;
    const location = C.Cartographic.fromCartesian(hit);
    return [C.Math.toDegrees(location.latitude), C.Math.toDegrees(location.longitude)];
  }
  function view() {
    const target = pick(new C.Cartesian2(globe.clientWidth/2, globe.clientHeight/2));
    if (!target) return null;
    const range = C.Cartesian3.distance(camera.positionWC, C.Cartesian3.fromDegrees(target[1],target[0]));
    return { center: target, zoom: Math.round(11 + Math.log2(54000/range)) };
  }
  let reading = 0, first, drawing = false;
  const pin = scene.primitives.add(new C.LabelCollection({scene}));
  function mark([lat,lon], text) {
    pin.add({ position: C.Cartesian3.fromDegrees(lon, lat), text, fillColor: C.Color.GOLD,
      heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Infinity,
      style: C.LabelStyle.FILL_AND_OUTLINE, outlineWidth: 3, font: 'bold 21px sans-serif' });
    scene.requestRender();
  }
  async function query([lat,lon]) {
    const seq = ++reading;
    info('reading').textContent = '读取高程…';
    info('details').textContent = '';
    try {
      const value = await heights.sample(lat,lon);
      if (signal.aborted || seq !== reading) return;
      info('reading').textContent = `高程 ${value.height.toFixed(1)} m　` +
        (value.slope == null ? '坡度未知' : `估算坡度 ${value.slope.toFixed(1)}%`);
      info('details').textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)} · ` +
        (value.local ? '地政总署 5 m 网格 · HKPD' : 'Mapzen DEM · 全球估算');
    } catch {
      if (seq === reading && !signal.aborted) info('reading').textContent = '无有效高程 · 请稍后重试';
    }
  }
  async function profile(from, to) {
    const seq = ++reading;
    const a = C.Cartographic.fromDegrees(from[1],from[0]);
    const b = C.Cartographic.fromDegrees(to[1],to[0]);
    if (C.Cartesian3.distance(C.Cartesian3.fromRadians(a.longitude,a.latitude),
        C.Cartesian3.fromRadians(b.longitude,b.latitude)) > 100000) {
      info('reading').textContent = '剖面长度不能超过 100 公里';
      return;
    }
    const segment = new C.EllipsoidGeodesic(a,b);
    const distance = segment.surfaceDistance;
    if (!(distance > 10 && distance <= 100000)) {
      info('reading').textContent = '请重新选择相距 10 米至 100 公里的两点';
      return;
    }
    info('reading').textContent = '采样地形剖面…';
    const positions = Array.from({length:65}, (_,i) => {
      const p = segment.interpolateUsingFraction(i/64);
      return [C.Math.toDegrees(p.latitude), C.Math.toDegrees(p.longitude)];
    });
    return drawProfile(seq, distance, positions, '直线');
  }

  tool('road').onclick = () => {
    if (!currentLine) return;
    const points = currentLine.map(([lat,lon]) => C.Cartesian3.fromDegrees(lon,lat));
    const lengths = [0];
    for (let i = 1; i < points.length; i++) {
      lengths.push(lengths[i-1] + C.Cartesian3.distance(points[i-1],points[i]));
    }
    const distance = lengths.at(-1);
    if (!distance) return;
    let edge = 1;
    const positions = Array.from({length:65}, (_,i) => {
      const at = distance * (i/64);
      while (edge < points.length-1 && lengths[edge] < at) edge++;
      const t = (at-lengths[edge-1]) / (lengths[edge]-lengths[edge-1] || 1);
      return currentLine[edge].map((n,j) => currentLine[edge-1][j]*(1-t) + n*t);
    });
    chart.hidden = true;
    pin.removeAll();
    first = null;
    info('reading').textContent = '正在采样沿线地形…';
    drawProfile(++reading, distance, positions, '沿线地形');
  };

  async function drawProfile(seq, distance, positions, label) {
    const level = Math.min(15, Math.floor(Math.log2(160000000 / distance)));
    try {
      const samples = await Promise.all(positions.map(([lat,lon]) => heights.sample(lat,lon,level)));
      if (seq !== reading || signal.aborted) return;
      const values = samples.map(s => s.height);
      const low = Math.min(...values), high = Math.max(...values);
      const ctx = chart.getContext('2d');
      ctx.clearRect(0,0,480,108);
      ctx.beginPath();
      values.forEach((v,i) => ctx.lineTo(i*7.5, 101 - (v-low)*94/Math.max(1,high-low)));
      ctx.strokeStyle = '#73ecce';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.lineTo(480,108); ctx.lineTo(0,108); ctx.closePath();
      ctx.fillStyle = '#73ecce33';
      ctx.fill();
      chart.hidden = false;
      info('reading').textContent = `${label} ${(distance/1000).toFixed(2)} km · ${Math.round(low)} – ${Math.round(high)} m`;
      info('details').textContent = (label === '直线' ? 'A → B' : '不代表桥面或隧道路面') + ' · 65 点采样 · ' +
        (samples.every(s => s.local) ? '香港 HKPD' : samples.some(s => s.local) ? '混合基准，仅供示意' : 'Mapzen DEM');
    } catch {
      if (seq === reading && !signal.aborted) info('reading').textContent = '剖面数据不完整，请缩短距离重试';
    }
  }
  widget.screenSpaceEventHandler.setInputAction(({position}) => {
    const point = pick(position);
    if (!point || onPick?.(point)) return;
    const item = scene.pick(position)?.id?.item;
    if (!drawing && item) {
      if (onSelect?.(item)) return;
      reading++;
      chart.hidden = true;
      info('reading').textContent = item.callsign;
      info('details').textContent = item.observed ? 'OpenSky · ' +
        (item.altitude == null ? '气压高度未知' : '气压高度 ' + Math.round(item.altitude) + ' m') : item.remarks || '';
      return;
    }
    if (!first) {
      pin.removeAll();
      chart.hidden = true;
    }
    if (!drawing) { mark(point,'⌖'); query(point); return; }
    if (!first) {
      reading++;
      first = point;
      mark(point,'A');
      info('reading').textContent = '选择剖面终点 B';
      info('details').textContent = '';
    } else {
      mark(point,'B');
      profile(first,point);
      first = null;
    }
  }, C.ScreenSpaceEventType.LEFT_CLICK);
  tool('base').onclick = () => { satellite = !satellite; setBase(); };
  tool('north').onclick = () => {
    const location = view();
    if (location) focus(...location.center, location.zoom);
  };
  tool('peak').onclick = () => {
    const peak = [22.411,114.124];
    focus(...peak, 14);
    pin.removeAll();
    chart.hidden = true;
    first = null;
    mark(peak,'⌖');
    query(peak);
  };
  tool('contours').onclick = () => {
    scene.globe.material = scene.globe.material ? undefined : C.Material.fromType('ElevationContour', {
      spacing: 100, width: 1.6, color: C.Color.fromCssColorString('#ffdc90'),
    });
    tool('contours').setAttribute('aria-pressed', Boolean(scene.globe.material));
    scene.requestRender();
  };
  tool('relief').onclick = () => {
    scene.verticalExaggeration = scene.verticalExaggeration === 1 ? 2 : 1;
    tool('relief').textContent = '地形 ×' + scene.verticalExaggeration;
    scene.requestRender();
  };
  tool('profile').onclick = () => {
    drawing = !drawing;
    first = null;
    reading++;
    pin.removeAll();
    chart.hidden = true;
    tool('profile').setAttribute('aria-pressed', drawing);
    info('reading').textContent = drawing ? '依次选择剖面起点 A 和终点 B' : '点击地面查询高程';
    info('details').textContent = '';
    scene.requestRender();
  };
  focus(...center,zoom);
  function zoomBy(direction) {
    const step = Math.max(100, camera.positionCartographic.height * 0.45);
    if (direction > 0) camera.zoomIn(step);
    else camera.zoomOut(step);
    scene.requestRender();
  }
  return { focus, update, view, setRoute, setStreet, fit, zoomBy };
}
