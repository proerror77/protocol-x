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
  return { C: window.Cesium, hk, atlas:config.atlas };
}

const imagery = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const streetMap = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
export const streetCredit = '© Esri, HERE, Garmin, OpenStreetMap contributors';
export const streetReference = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';
export const streetReferenceCredit = '© Esri, HERE, Garmin, OpenStreetMap contributors';
export function radarTemplate(url) {
  return typeof url==='string' && /^https:\/\/tilecache\.rainviewer\.com\/v2\/radar\/[0-9a-f]{8,64}\/256\/\{z\}\/\{x\}\/\{y\}\/2\/[01]_[01]\.png$/i.test(url) ? url : '';
}
export function layerOpacity(value, fallback=1) {
  return Number.isFinite(value)?Math.min(1,Math.max(0,value)):fallback;
}
const gray = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const credit = '© Esri, Maxar, Earthstar Geographics, GIS User Community';

// Choose screen-space labels in priority order. Coordinates never move; only captions collapse.
export function captionSpace(occupied,kind,x,y,width,height) {
  const person=kind==='tak';
  const box=kind==='sky'?[x-14,y-14,x+103,y+15]:
    person?[x-65,y-40,x+65,y+4]:[x-68,y-43,x+68,y+4];
  const crowded=!person && (box[0]<0||box[1]<0||box[2]>width||box[3]>height||
    occupied.some(b=>box[0]<b[2] && box[2]>b[0] && box[1]<b[3] && box[3]>b[1]));
  occupied.push(crowded?[x-13,y-14,x+13,y+14]:box);
  return !crowded;
}

export async function openTerrain(host, { center, zoom, signal, onError, onPick, onSelect, onReady, makePersonPin, street=false }) {
  ready ??= resources().catch(e => { ready = null; throw e; });
  const { C, hk, atlas } = await ready;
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
    <div class="terrain-orbit" role="group" aria-label="三维视角">
      <button data-tool="orbit" aria-pressed="false" title="切换拖动方式">旋转</button>
      <button data-tool="left" aria-label="左转 30 度">↶</button>
      <button data-tool="compass" title="拖动调整方向和俯仰，点击朝北" aria-label="朝北并重置俯仰"><i>↑</i><span>0°</span></button>
      <button data-tool="right" aria-label="右转 30 度">↷</button>
      <button data-tool="tiltUp" aria-label="降低俯视角度">▴</button>
      <button data-tool="tiltDown" aria-label="增加俯视角度">▾</button>
    </div>
    <div class="terrain-info">
      <small data-info="loading">正在加载底图与地形…</small>
      <strong data-info="reading">点击查高程 · 开启旋转后拖动地图</strong>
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
  const mapPins=[];
  // Keep interactive markers accessible above WebGL while the globe moves or terrain refines.
  scene.postRender.addEventListener(()=>{
    const occupied=[];
    const width=globe.clientWidth,height=globe.clientHeight;
    for(const {node,point,altitude,heading,kind} of mapPins) {
      point.height=altitude??scene.globe.getHeight(point)??0;
      const world=C.Cartographic.toCartesian(point);
      const pos=C.SceneTransforms.worldToWindowCoordinates(scene,world);
      const visible=pos && pos.x>=0 && pos.x<width && pos.y>=0 && pos.y<height
        && C.Cartesian3.dot(world,C.Cartesian3.subtract(camera.positionWC,world,new C.Cartesian3()))>0;
      node.hidden=!visible;
      if(!visible) continue;
      node.classList.toggle('compact-pin',!captionSpace(occupied,kind,pos.x,pos.y,width,height));
      node.style.left=pos.x+'px';
      node.style.top=pos.y+'px';
      if(heading!=null) {
        // A projected north/east offset also handles pitched and rotated cameras.
        const ahead=C.Cartesian3.fromRadians(point.longitude+Math.sin(heading)*0.00002/Math.max(0.01,Math.cos(point.latitude)),
          point.latitude+Math.cos(heading)*0.00002,point.height);
        const next=C.SceneTransforms.worldToWindowCoordinates(scene,ahead);
        if(next) node.style.setProperty('--heading',Math.atan2(next.x-pos.x,pos.y-next.y)+'rad');
      }
    }
  });
  const layers = scene.imageryLayers;
  let base, radar, lastRadar, reference, overlayStreets=false, satellite=true;
  let forecastLayer,forecastKey,forecastAlpha,forecastGeneration=0;
  function syncForecast(image,alpha) {
    forecastAlpha=alpha;
    if(forecastKey===image?.key) {
      if(forecastLayer)forecastLayer.alpha=alpha;
      return;
    }
    // A → B → A can resolve out of order. Only the most recent request may publish.
    const generation=++forecastGeneration;
    if(forecastLayer)layers.remove(forecastLayer);
    forecastLayer=null;
    forecastKey=image?.key;
    if(!image)return;
    const rectangle=C.Rectangle.fromDegrees(image.west,image.south,image.east,image.north);
    C.SingleTileImageryProvider.fromUrl(image.globe,{rectangle,credit:'香港天文台 · 降雨临近预报'}).then(provider=>{
      if(signal.aborted||forecastGeneration!==generation)return;
      forecastLayer=layers.addImageryProvider(provider,1);
      forecastLayer.alpha=forecastAlpha;
      scene.requestRender();
    }).catch(()=>{if(!signal.aborted&&forecastGeneration===generation)warn('降雨预报图层加载失败');});
  }
  function syncReference() {
    if(overlayStreets && !street && satellite) {
      if(!reference) {
        const provider=new C.UrlTemplateImageryProvider({url:streetReference,maximumLevel:18,credit:streetReferenceCredit});
        provider.errorEvent.addEventListener(()=>warn('部分道路注记未加载'));
        reference=layers.addImageryProvider(provider);
      }
      layers.raiseToTop(reference);
    } else if(reference) {
      layers.remove(reference);
      reference=null;
    }
  }
  function setStreet(value) {
    if (value===street) return;
    street=value;
    setBase();
    scene.requestRender();
  }
  function setBase() {
    if (base) layers.remove(base);
    const tiles = new C.UrlTemplateImageryProvider(street && atlas ? {
      url:'/terrain/atlas/{z}/{x}/{y}.webp',minimumLevel:8,maximumLevel:15,
      rectangle:C.Rectangle.fromDegrees(113.8,22.1,114.5,22.6),
      credit:new C.Credit('© OpenStreetMap contributors · 香港地政总署',true),
    } : { url: street ? streetMap : satellite ? imagery : gray,
      maximumLevel: street || satellite ? 18 : 16, credit:street ? streetCredit : credit });
    tiles.errorEvent.addEventListener(() => warn('部分底图未加载 · 高程单独读取'));
    base = layers.addImageryProvider(tiles, 0);
    syncReference();
    tool('base').hidden=street;
    tool('base').textContent = satellite ? '灰阶' : '卫星';
  }
  setBase();
  const labels = scene.primitives.add(new C.LabelCollection({scene}));
  const paths = scene.groundPrimitives.add(new C.PrimitiveCollection());
  const routeLabels = scene.primitives.add(new C.LabelCollection({scene}));
  const road = scene.groundPrimitives.add(new C.PrimitiveCollection());
  function groundLine(collection, positions, color, width, alpha=1) {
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
        material: C.Material.fromType('Color', { color: C.Color.fromCssColorString(color).withAlpha(alpha) }),
      }),
    }));
  }
  let currentLine, currentRoute={}, routeAlpha=1, routeVisible=true, routeText=true;
  function setRoute(options={}) {
    if(signal.aborted) return;
    currentRoute=options;
    routeAlpha=layerOpacity(options.opacity,routeAlpha);
    routeVisible=options.visible!==false;
    routeText=options.labels!==false;
    const {origin,destination,line,original,via}=options;
    if (currentLine && (line!==currentLine || !routeVisible || !routeAlpha)) {
      reading++;
      chart.hidden = true;
      info('reading').textContent = '路线已更新 · 可重新采样';
      info('details').textContent = '';
    }
    currentLine = line;
    tool('road').hidden = !line || !routeVisible || !routeAlpha;
    road.removeAll();
    routeLabels.removeAll();
    if (!routeVisible || !routeAlpha) {scene.requestRender();return;}
    if (original) groundLine(road, original, '#ed6928', 8, routeAlpha);
    if (line) groundLine(road, line, street ? '#1455da' : '#59ffe3', 5, routeAlpha);
    if(!routeText) {scene.requestRender();return;}
    for (const [point, text] of [[origin,'A'], [via,'经'], [destination,'B']]) {
      if (point) routeLabels.add({ text, position: C.Cartesian3.fromDegrees(point[1],point[0]),
        heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Infinity,
        fillColor:C.Color.GOLD.withAlpha(routeAlpha), backgroundColor:C.Color.BLACK.withAlpha(0.78*routeAlpha),
        font:'bold 18px sans-serif', showBackground:true });
    }
    scene.requestRender();
  }
  let oriented=false;
  function fit(line) {
    const sphere = C.BoundingSphere.fromPoints(line.map(([lat,lon]) => C.Cartesian3.fromDegrees(lon,lat)));
    const portrait = Math.max(1, globe.clientHeight / Math.max(1, globe.clientWidth));
    camera.viewBoundingSphere(sphere, new C.HeadingPitchRange(oriented?camera.heading:0,oriented?camera.pitch:-1.05,Math.max(1800, sphere.radius*3*portrait)));
    camera.lookAtTransform(C.Matrix4.IDENTITY);
    scene.requestRender();
  }
  let signature = '';
  function update({ items = [], routes = [], radarUrl = '', opacity={}, labels:showLabels=true, streetLabels=false, forecastImage=null }) {
    if (signal.aborted) return;
    overlayStreets=Boolean(streetLabels);
    syncForecast(forecastImage,layerOpacity(opacity.forecast,.62));
    const url=radarTemplate(radarUrl);
    if (lastRadar !== url) {
      lastRadar=url;
      if (radar) layers.remove(radar);
      radar=null;
      if(url) {
        const provider=new C.UrlTemplateImageryProvider({url,maximumLevel:7,
          credit:new C.Credit('<a href="https://www.rainviewer.com/" target="_blank" rel="noopener noreferrer">Weather data by RainViewer</a>',true)});
        provider.errorEvent.addEventListener(()=>{if(lastRadar===url) warn('部分降雨雷达瓦片未加载');});
        radar=layers.addImageryProvider(provider);
      }
    }
    if(radar) {
      radar.alpha=layerOpacity(opacity.radar,0.45);
      radar.show=radar.alpha>0;
    }
    syncReference();
    const alpha=layerOpacity(opacity.route,routeAlpha);
    if(routeAlpha!==alpha || routeText!==showLabels)
      setRoute({...currentRoute,opacity:alpha,labels:showLabels});
    scene.requestRender();
    const key=JSON.stringify([items,routes,showLabels,opacity.sky,opacity.weather,opacity.tak,opacity.sites,alpha]);
    if(key===signature) return;
    signature=key;
    for(const pin of mapPins.splice(0)) pin.node.remove();
    labels.removeAll();
    paths.removeAll();
    for(const item of items) {
      const {latitude,longitude,geometric_altitude:altitude}=item;
      const kind=item.layer || (item.site?'sites':item.observed?'sky':'tak');
      const alpha=layerOpacity(opacity[kind]);
      if(!alpha || !Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
      const airborne=kind==='sky' && !item.ground;
      const elevated=airborne && Number.isFinite(altitude);
      if((item.linked||item.layer==='sky'||item.layer==='weather') && makePersonPin) {
        const node=makePersonPin(item,onSelect,showLabels);
        node.style.opacity=alpha;
        node.hidden=true;
        globe.append(node);
        mapPins.push({node,kind,point:C.Cartographic.fromDegrees(longitude,latitude),altitude:elevated?altitude:null,
          heading:kind==='sky' && Number.isFinite(item.heading)?C.Math.toRadians(item.heading):null});
        continue;
      }
      const position=C.Cartesian3.fromDegrees(longitude,latitude,elevated?altitude:0);
      const color=C.Color.fromCssColorString(item.color||'#8ae9ff').withAlpha(alpha);
      const heightReference=elevated?C.HeightReference.NONE:C.HeightReference.CLAMP_TO_GROUND;
      const id={item};
      const suffix=elevated?' · '+Math.round(altitude)+' m':airborne?' · 平面位置':'';
      labels.add({id,position,heightReference,text:(airborne?'✈':'●')+(showLabels?' '+item.callsign+suffix:''),
        font:showLabels?'14px sans-serif':'bold 20px sans-serif',fillColor:color,showBackground:true,
        backgroundColor:C.Color.BLACK.withAlpha(0.7*alpha),pixelOffset:new C.Cartesian2(0,-14),
        disableDepthTestDistance:Infinity});
    }
    const priority={tak:0,weather:1,sky:2};
    mapPins.sort((a,b)=>priority[a.kind]-priority[b.kind]);
    if(alpha>0) for(const route of routes) groundLine(paths,route.positions,route.color,3,alpha);
    scene.requestRender();
  }

  function focus(lat, lon, level = 12) {
    const range = Math.max(1300, Math.min(15000000, 54000 * 2 ** (11-level)));
    camera.lookAt(C.Cartesian3.fromDegrees(lon, lat), new C.HeadingPitchRange(oriented?camera.heading:0, oriented?camera.pitch:C.Math.toRadians(-42), range));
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
  const compass=tool('compass');
  const turn=(degrees,tilt,reset=false)=>{
    const pixel=new C.Cartesian2(globe.clientWidth/2,globe.clientHeight/2);
    const ray=camera.getPickRay(pixel);
    const pivot=(ray&&scene.globe.pick(ray,scene)) || camera.pickEllipsoid(pixel);
    if(!pivot) {warn('请先回到全线视角');return;}
    const range=C.Cartesian3.distance(camera.positionWC,pivot);
    oriented=true;
    const heading=reset?0:camera.heading+C.Math.toRadians(degrees);
    const pitch=C.Math.toRadians(reset?-45:Math.max(-88,Math.min(-20,C.Math.toDegrees(camera.pitch)+tilt)));
    camera.lookAt(pivot,new C.HeadingPitchRange(heading,pitch,range));
    camera.lookAtTransform(C.Matrix4.IDENTITY);
    scene.requestRender();
  };
  scene.postRender.addEventListener(()=>{
    const angle=Math.round(C.Math.toDegrees(camera.heading))%360;
    const pitch=Math.round(C.Math.toDegrees(camera.pitch));
    if(compass.dataset.heading!==String(angle)) {
      compass.dataset.heading=angle;
      compass.querySelector('i').style.transform='rotate('+(-angle)+'deg)';
      compass.querySelector('span').textContent=angle+'°';
    }
    compass.dataset.pitch=pitch;
  });
  tool('north').onclick=()=>turn(0,0,true);
  tool('left').onclick=()=>turn(-30,0);
  tool('right').onclick=()=>turn(30,0);
  tool('tiltUp').onclick=()=>turn(0,10);
  tool('tiltDown').onclick=()=>turn(0,-10);
  const controls=scene.screenSpaceCameraController;
  let orbit=false;
  tool('orbit').onclick=()=>{
    orbit=!orbit;
    tool('orbit').setAttribute('aria-pressed',orbit);
    globe.classList.toggle('orbit-mode',orbit);
    controls.enableRotate=!orbit;
    controls.enableTilt=!orbit;
    info('reading').textContent=orbit?'拖动调整方向与俯仰 · 再点旋转返回平移':'点击地面查询高程';
  };
  // Apply yaw / pitch about the centre terrain hit. Keep wheel and pinch zoom available.
  function orbitDrag(node,enabled) {
    let drag=null,skipClick=false;
    node.addEventListener('pointerdown',e=>{
      if(!enabled()||e.button!==0||!e.isPrimary) {drag=null;return;}
      skipClick=false;
      drag={x:e.clientX,y:e.clientY,id:e.pointerId};
      node.setPointerCapture(e.pointerId);
    },{signal});
    node.addEventListener('pointermove',e=>{
      if(!drag||e.pointerId!==drag.id||!enabled()) return;
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
      if(!skipClick && Math.hypot(dx,dy)<4) return;
      skipClick=true;
      turn(dx*0.45,-dy*0.25);
      drag.x=e.clientX;drag.y=e.clientY;
    },{signal});
    node.addEventListener('lostpointercapture',()=>{drag=null;},{signal});
    node.addEventListener('click',e=>{
      if(skipClick && e.detail) {e.preventDefault();e.stopImmediatePropagation();}
      skipClick=false;
    },{signal,capture:true});
  }
  orbitDrag(compass,()=>true);
  orbitDrag(scene.canvas,()=>orbit);
  compass.onclick=()=>turn(0,0,true);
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
