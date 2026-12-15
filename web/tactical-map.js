import { transferContext } from './transfer-context.js?v=field-sync-1';
import { trafficReviews } from './traffic-review.js';
import { trafficEta } from './traffic-eta.js?v=field-sync-1';
import { googleGround } from './google-ground.js';
import { routePlanner } from './route-planner.js?v=field-sync-1';
import { taskLocations } from './live.js?v=flights-map-1';

const DEFAULT_CENTER = [22.342, 114.104];
const DEFAULT_ZOOM = 12;

const BASEMAPS = {
  dark: {
    label: '暗色战术',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    overlayUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri Dark Gray Canvas',
    maxZoom: 16,
  },
  google: {label:'Google 街道',type:'roadmap'},
  hybrid: {label:'Google 卫星混合',type:'hybrid'},
  atlas: {label:'香港街道',url:'/terrain/atlas/{z}/{x}/{y}.webp',
    attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · 香港地政总署',
    maxZoom:19,maxNativeZoom:15,minNativeZoom:8,bounds:[[22.1,113.8],[22.6,114.5]]},
  topo: {
    label: '地形等高线',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenTopoMap',
    maxZoom: 17,
  },
  street: {
    label: 'OSM 街道',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap',
    maxZoom: 19,
  },
};

const BUILTIN_ZONES = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'HKG 香港国际机场 · T1 接机区', kind: 'airport_zone' },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [113.918, 22.302], [113.944, 22.302], [113.944, 22.320], [113.918, 22.320], [113.918, 22.302],
        ]],
      },
    },
    {
      type: 'Feature',
      properties: { name: '粉岭高尔夫球场 · 主活动指挥区', kind: 'venue_zone' },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [114.111, 22.490], [114.129, 22.490], [114.129, 22.505], [114.111, 22.505], [114.111, 22.490],
        ]],
      },
    },
  ],
};

function parseKmlToGeoJson(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('KML XML 格式无法解析');
  const features = [];
  const parseCoords = (text) =>
    text.trim().split(/\s+/).map((pair) => {
      const [lon, lat] = pair.split(',').map(Number);
      return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
    }).filter(Boolean);

  for (const pm of doc.querySelectorAll('Placemark')) {
    const name = pm.querySelector('name')?.textContent?.trim() || 'KML 要素';
    const description = pm.querySelector('description')?.textContent?.trim() || '';
    const pointCoords = pm.querySelector('Point > coordinates')?.textContent;
    const lineCoords = pm.querySelector('LineString > coordinates')?.textContent;
    const polyCoords = pm.querySelector('Polygon outerBoundaryIs LinearRing coordinates')?.textContent;

    if (pointCoords) {
      const coords = parseCoords(pointCoords);
      if (coords.length) features.push({ type: 'Feature', properties: { name, description }, geometry: { type: 'Point', coordinates: coords[0] } });
    } else if (lineCoords) {
      const coords = parseCoords(lineCoords);
      if (coords.length >= 2) features.push({ type: 'Feature', properties: { name, description }, geometry: { type: 'LineString', coordinates: coords } });
    } else if (polyCoords) {
      const coords = parseCoords(polyCoords);
      if (coords.length >= 3) features.push({ type: 'Feature', properties: { name, description }, geometry: { type: 'Polygon', coordinates: [coords] } });
    }
  }
  if (!features.length) throw new Error('KML 文件中未找到 Point / LineString / Polygon 要素');
  return { type: 'FeatureCollection', features };
}

function parseGpxToGeoJson(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('GPX XML 格式无法解析');
  const features = [];
  for (const wpt of doc.querySelectorAll('wpt')) {
    const lat = Number(wpt.getAttribute('lat'));
    const lon = Number(wpt.getAttribute('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const name = wpt.querySelector('name')?.textContent?.trim() || 'GPX 航点';
    const description = wpt.querySelector('desc')?.textContent?.trim() || '';
    features.push({ type: 'Feature', properties: { name, description }, geometry: { type: 'Point', coordinates: [lon, lat] } });
  }
  for (const trk of doc.querySelectorAll('trk')) {
    const name = trk.querySelector('name')?.textContent?.trim() || 'GPX 轨迹';
    for (const seg of trk.querySelectorAll('trkseg')) {
      const coords = [...seg.querySelectorAll('trkpt')]
        .map((pt) => [Number(pt.getAttribute('lon')), Number(pt.getAttribute('lat'))])
        .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
      if (coords.length >= 2) {
        features.push({ type: 'Feature', properties: { name }, geometry: { type: 'LineString', coordinates: coords } });
      }
    }
  }
  for (const rte of doc.querySelectorAll('rte')) {
    const name = rte.querySelector('name')?.textContent?.trim() || 'GPX 路线';
    const coords = [...rte.querySelectorAll('rtept')]
      .map((pt) => [Number(pt.getAttribute('lon')), Number(pt.getAttribute('lat'))])
      .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
    if (coords.length >= 2) {
      features.push({ type: 'Feature', properties: { name }, geometry: { type: 'LineString', coordinates: coords } });
    }
  }
  if (!features.length) throw new Error('GPX 文件中未找到航点或轨迹');
  return { type: 'FeatureCollection', features };
}

function parseCsvToGeoJson(csvText) {
  const lines = csvText.trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error('CSV 至少需要表头和一行坐标数据');
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const latIdx = headers.findIndex((h) => ['lat', 'latitude', '纬度'].includes(h));
  const lonIdx = headers.findIndex((h) => ['lon', 'lng', 'longitude', '经度'].includes(h));
  const nameIdx = headers.findIndex((h) => ['name', 'title', 'callsign', 'label', '名称'].includes(h));
  const descIdx = headers.findIndex((h) => ['desc', 'description', 'remarks', 'note', '备注'].includes(h));
  if (latIdx < 0 || lonIdx < 0) throw new Error('CSV 需包含 lat/latitude 与 lon/lng/longitude 列');

  const features = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const lat = Number(cols[latIdx]);
    const lon = Number(cols[lonIdx]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    features.push({
      type: 'Feature',
      properties: {
        name: (nameIdx >= 0 && cols[nameIdx]) || `CSV 点位 #${i}`,
        description: (descIdx >= 0 && cols[descIdx]) || '',
      },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    });
  }
  if (!features.length) throw new Error('CSV 中未找到有效经纬度记录');
  return { type: 'FeatureCollection', features };
}

function makeUuid() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function escapeHtml(text) {
  return String(text || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function createTacticalMap({ api, context, showSuccess, showError, selectTask, refreshWorkspace }) {
  const root = document.querySelector('#tactical-workspace');
  if (!root) return { refresh: () => {}, setVisible: () => {} };

  const canvas = root.querySelector('#tactical-map-canvas');
  const stage = root.querySelector('#tactical-stage');
  const otsFrame = root.querySelector('#tactical-ots-frame');
  const otsPill = root.querySelector('#tactical-ots-pill');
  const otsOpenLink = root.querySelector('#tactical-ots-open');
  const telemetry = root.querySelector('#tactical-telemetry');
  const toast = root.querySelector('#tactical-toast');
  const modeButtons = root.querySelectorAll('[data-tactical-mode]');
  const basemapContainer = root.querySelector('#tactical-basemaps');
  const builtinList = root.querySelector('#tactical-builtin-layers');
  const customList = root.querySelector('#tactical-custom-layers');
  const entityList = root.querySelector('#tactical-entity-list');
  const toggleLayersBtn = root.querySelector('#tactical-toggle-layers');
  const dropPointBtn = root.querySelector('#tactical-drop-point');
  const importLayerBtn = root.querySelector('#tactical-import-layer');
  const importInput = root.querySelector('#tactical-layer-file');
  const addXyzBtn = root.querySelector('#tactical-add-xyz');
  const layerColorInput = root.querySelector('#tactical-layer-color');
  const refreshBtn = root.querySelector('#tactical-refresh');

  const pointDialog = document.querySelector('#tactical-point-dialog');
  const pointForm = document.querySelector('#tactical-point-form');
  const pointTitle = document.querySelector('#tactical-point-title');
  const pointCoords = document.querySelector('#tactical-point-coords');
  const pointCancel = document.querySelector('#tactical-point-cancel');

  const xyzDialog = document.querySelector('#tactical-xyz-dialog');
  const xyzForm = document.querySelector('#tactical-xyz-form');
  const xyzName = document.querySelector('#tactical-xyz-name');
  const xyzUrl = document.querySelector('#tactical-xyz-url');
  const xyzCancel = document.querySelector('#tactical-xyz-cancel');

  let map = null;
  let activeBasemapKey, config, ground, baseEpoch=0;
  const selectBase=root.querySelector('#base-choice');
  const trafficControl=root.querySelector('#traffic-control');
  let stations=[],weatherKey='',nextWeather=0;
  let activeTileLayer = null;
  let activeTileOverlay = null;
  let weatherRadarLayer = null;

  let mode = 'fused';
  let terrain, terrainRequest, radarUrl;
  const terrainHost = root.querySelector('#terrain-host');
  const toggleTerrain = root.querySelector('#map-3d');
  let dropMode = false;
  let pendingLatLng = null;
  let mapState = null;
  let flightEntities = [];
  let generation = 0;
  let loading = false;
  let air = null;
  let nextAir = 0;
  let airPending = false;
  let radarTime = 0;
  let preferredUid;
  let signature;
  const clock = seconds => new Date(seconds * 1000).toLocaleTimeString('zh-CN', { hour12: false });
  const field = id => root.querySelector('#map-' + id);
  let localPoints = [];
  let visible = false;

  const overlayGroups = {
    friendly_pli: { label: '人员与车辆', color: '#34d399', visible: true, group: null, count: 0 },
    flights: { label: 'OpenSky · 区域航空器', color: '#38bdf8', visible: true, group: null, count: 0 },
    weather: { label: '气象实测与雷达', color: '#22d3ee', visible: false, group: null, count: 0 },
    outbound: { label: '出站历史 · 非当前定位', color: '#94a3b8', visible: false, group: null, count: 0 },
    markers: { label: '任务标点 / CoT 点位', color: '#f0be84', visible: true, group: null, count: 0 },
    geochat: { label: 'CoT 通联 / 告警', color: '#f87171', visible: true, group: null, count: 0 },
    zones: { label: '场地与机场参考围栏', color: '#a78bfa', visible: true, group: null, count: BUILTIN_ZONES.features.length },
  };
  const customLayers = new Map();
  let routeGroup;
  const routePanel = root.querySelector('#route-panel');
  let trafficLine, googleReady = false;
  const reviews = trafficReviews({
    root, api, context, alternatives: () => planner.alternatives(),
  });
  const eta = trafficEta({
    panel: routePanel, api, context, reviews,
    availability() {
      if (!visible || document.hidden) return '返回地图后可查询路况。';
      if (terrainRequest || mode !== 'fused') return '请切换到二维融合地图查询路况。';
      if (!config?.googleBrowserKey) return '请在已启用 Google Maps 的 TOC 正式域名查询路况。';
      if (!config.trafficRouting) return '此活动尚未启用路况估时，请联系管理员。';
      return googleReady ? '' : '请选择 Google 街道或卫星混合底图查询路况。';
    },
    draw(line) {
      trafficLine?.remove();
      trafficLine = null;
      if (!map) return;
      if (line) {
        trafficLine = window.L.polyline(line, {
          weight: 5, color: '#f16b19', dashArray: '12 5', interactive: false,
        }).addTo(map);
      }
      map.invalidateSize({pan:false});
    },
  });
  document.addEventListener('visibilitychange', eta.sync);
  const planner = routePlanner({
    panel: routePanel, api, context, eta,
    change() {
      transfers.routeChanged();
      field('route').setAttribute('aria-pressed',String(!routePanel.hidden));
      routeGroup?.clearLayers();
      const { origin, destination, line, via, previous } = planner.geometry;
      if (routeGroup) {
        if(previous)window.L.polyline(previous,{weight:4,color:'#804329',dashArray:'7 7',interactive:false}).addTo(routeGroup);
        if(line) {
          window.L.polyline(line,{weight:9,color:'white',opacity:.9,interactive:false}).addTo(routeGroup);
          window.L.polyline(line,{weight:5,color:'#1559ce',interactive:false}).addTo(routeGroup);
        }
        for (const [point, label] of [[origin,'A'],[via,'途经'],[destination,'B']]) {
          if (point) window.L.circleMarker(point, { color: '#ffcb88', radius: 6, interactive: false })
            .addTo(routeGroup).bindTooltip(label, { permanent: true });
        }
        map.invalidateSize();
      }
      terrain?.setRoute(planner.geometry);
    },
    fit(line) {
      map?.fitBounds(line, {padding: [35,35], animate:false});
      terrain?.fit(line);
    },
  });
  const transfers=transferContext({root,api,context,planner,selectTask,refreshWorkspace,
    prepare() {
      setMode('fused');
      if(dropMode)dropPointBtn.click();
    },
    focus(point) {
      if (terrain) terrain.focus(point.latitude,point.longitude,16);
      else if(map) map.setView([point.latitude,point.longitude],16);
    },
  });
  field('route').onclick = () => {
    setMode('fused');
    if (dropMode) dropPointBtn.click();
    if (routePanel.hidden) { planner.start(); inspect(); }
    else planner.reset();
  };

  function setToast(msg) {
    toast.textContent = msg || '';
  }

  function ensureMap() {
    if (map) return true;
    if (typeof window.L === 'undefined') {
      canvas.innerHTML = '<div class="tactical-fallback">地图引擎加载失败（当前离线或未加载 Leaflet）。可切换到「原生 OTS」视图或联网后刷新。</div>';
      return false;
    }
    const L = window.L;
    map = L.map(canvas, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: true, zoomAnimation:false, minZoom:8, maxZoom:19,
      preferCanvas: true,
    });
    routeGroup = L.layerGroup().addTo(map);
    ground=googleGround(root.querySelector('#google-ground'),map,()=>{
      if(BASEMAPS[activeBasemapKey]?.type)fallback();
    });
    for (const key of Object.keys(overlayGroups)) {
      const group = overlayGroups[key];
      try {
        const saved=localStorage.getItem('toc-layer-'+key);
        if(saved!==null)group.visible=saved==='true';
      }catch{}
      group.group = L.layerGroup();
      if (group.visible) group.group.addTo(map);
    }
    renderZones();
    renderWeatherStations();
    map.on('mousemove', (e) => {
      telemetry.textContent = `LAT ${e.latlng.lat.toFixed(5)}  LON ${e.latlng.lng.toFixed(5)}  Z${map.getZoom()}`;
    });
    function showCenter() {
      const c = map.getCenter();
      telemetry.textContent = `LAT ${c.lat.toFixed(5)}  LON ${c.lng.toFixed(5)}  Z${map.getZoom()}`;
    }
    showCenter();
    map.on('moveend mouseout',showCenter);
    // Leaflet features (including the airport zone) can consume a click before
    // it reaches the map. Only claim it when the planner accepts a point.
    canvas.addEventListener('click', event => {
      if (!event.target.closest('.leaflet-overlay-pane, .leaflet-marker-pane, .leaflet-tooltip-pane') ||
          !event.detail || map.dragging.moved() || map.boxZoom.moved()) return;
      const {lat,lng}=map.mouseEventToLatLng(event);
      if (planner.pick([lat,lng])) {
        event.preventDefault();
        event.stopImmediatePropagation();
        map.closePopup();
      }
    },true);
    map.on('click', (e) => {
      if (planner.pick([e.latlng.lat, e.latlng.lng]) || !dropMode) return;
      pendingLatLng = e.latlng;
      pointCoords.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
      pointTitle.value = '';
      if (pointDialog && !pointDialog.open) pointDialog.showModal();
      pointTitle.focus();
    });
    renderBasemapControls();
    return true;
  }

  function available(key) {
    if(!Object.hasOwn(BASEMAPS,key))return false;
    if(key==='atlas')return Boolean(config?.atlas);
    return Boolean(BASEMAPS[key]) && (!BASEMAPS[key].type || Boolean(config?.googleBrowserKey));
  }

  async function configureBase() {
    const epoch=generation;
    try {
      const result=await api('/api/events/'+encodeURIComponent(context().eventId)+'/map-config',
        {signal:AbortSignal.timeout(7000),cache:'no-store'});
      if(epoch!==generation)return;
      config={...result,googleBrowserKey:location.hostname==='protocolx.mandonothing.com'?result.googleBrowserKey:null};
    } catch {
      if(epoch!==generation)return;
      config={};
    }
    reviews.configure(config.trafficReviews === true);
    transfers.configure(config);
    let saved;
    try {saved=localStorage.getItem('toc-base-v2');} catch {}
    setBasemap(available(saved)?saved:config.googleBrowserKey?'google':config.atlas?'atlas':'street');
  }

  function fallback() {
    const next=config?.atlas?'atlas':'street';
    if(activeBasemapKey===next) {
      field('base-status').textContent='底图未加载 · 请切换来源';
      return;
    }
    setBasemap(next);
    setToast('底图加载失败，已切换至'+BASEMAPS[next].label);
  }

  async function setBasemap(key,remember=false) {
    if(!map||!Object.hasOwn(BASEMAPS,key)||!available(key))return;
    const token=++baseEpoch;
    googleReady=false;
    eta.sync();
    activeBasemapKey=key;
    setToast('');
    canvas.classList.toggle('atlas-view',key==='atlas');
    map.setMaxBounds(key==='atlas'?[[22.08,113.72],[22.67,114.58]]:null);
    const cfg=BASEMAPS[key];
    map.setMaxZoom(cfg.maxZoom ?? 19);
    renderBasemapControls();
    field('base-status').textContent=cfg.label+' · 加载中';
    if(cfg.type) {
      try {
        if(!await ground.show(config.googleBrowserKey,cfg.type,field('traffic').checked)||token!==baseEpoch)return;
      } catch {if(token===baseEpoch)fallback();return;}
    } else ground.hide();
    for(const layer of [activeTileLayer,activeTileOverlay])if(layer)map.removeLayer(layer);
    activeTileLayer=activeTileOverlay=null;
    if(!cfg.type) {
      const {url,label,overlayUrl,...options}=cfg;
      activeTileLayer=window.L.tileLayer(url,options);
      let failures=0,success=0;
      activeTileLayer.on('tileload',()=>{success++;});
      activeTileLayer.on('tileerror',()=>{
        if(token===baseEpoch && ++failures>=3 && !success)fallback();
      });
      activeTileLayer.on('loading',()=>{success=failures=0;});
      activeTileLayer.addTo(map);
      if(overlayUrl)activeTileOverlay=window.L.tileLayer(overlayUrl,{maxZoom:cfg.maxZoom,opacity:.85}).addTo(map);
    }
    googleReady=Boolean(cfg.type);
    eta.sync();
    if(remember)try{localStorage.setItem('toc-base-v2',key);}catch{}
    showBaseStatus();
    field('base-status').classList.add('fresh');
  }

  selectBase.onchange=()=>setBasemap(selectBase.value,true);
  field('traffic').onchange=()=>ground.toggle(field('traffic').checked);
  function showBaseStatus() {
    const label=BASEMAPS[activeBasemapKey]?.label || '底图加载中';
    field('base-status').textContent=mode==='ots'?'OpenTAKServer':
      terrainRequest?(config?.atlas?'香港街道 · 本地地形':'Cesium 地形'):label;
  }
  function renderBasemapControls() {
    basemapContainer.replaceChildren();
    selectBase.replaceChildren();
    trafficControl.hidden=!BASEMAPS[activeBasemapKey]?.type;
    for(const key of ['google','hybrid','atlas','street','dark','topo']) {
      if(!available(key))continue;
      const cfg=BASEMAPS[key];
      const selected=key===activeBasemapKey;
      selectBase.add(new Option(cfg.label,key,false,selected));
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='tactical-basemap-btn'+(selected?' active':'');
      btn.textContent=cfg.label;
      btn.setAttribute('aria-pressed',String(selected));
      btn.onclick=()=>setBasemap(key,true);
      basemapContainer.append(btn);
    }
  }

  function renderZones() {
    const group = overlayGroups.zones.group;
    if (!group || typeof window.L === 'undefined') return;
    group.clearLayers();
    window.L.geoJSON(BUILTIN_ZONES, {
      style: {
        color: '#a78bfa',
        weight: 1.5,
        dashArray: '5 4',
        fillColor: '#a78bfa',
        fillOpacity: 0.1,
      },
      onEachFeature: (feature, layer) => {
        layer.bindPopup(`<div class="tactical-popup-title">${escapeHtml(feature.properties?.name)}</div><div class="tactical-popup-meta">参考地理围栏</div>`);
      },
    }).addTo(group);
  }

  function renderWeatherStations() {
    const rows=stations.filter(s=>s.observed*1000<=Date.now() && s.expires*1000>Date.now());
    const key=JSON.stringify(rows);
    if(weatherKey===key)return;
    weatherKey=key;
    const layer=overlayGroups.weather;
    layer.count=rows.length;
    layer.group.clearLayers();
    for(const st of rows) {
      const label=[st.temperature!=null?st.temperature+' °C':'',st.rain!=null?'过去一小时 '+st.rain+' mm':''].filter(Boolean).join(' · ');
      window.L.circleMarker([st.latitude,st.longitude],{radius:6,color:'#fff',weight:2,fillColor:st.rain>0?'#005eb8':'#087e89',fillOpacity:1})
        .bindPopup('<b>'+escapeHtml(st.callsign)+'</b><br>'+escapeHtml(label)+'<br>香港天文台 · '+clock(st.observed)).addTo(layer.group);
    }
    if(weatherRadarLayer && radarTime)weatherRadarLayer.addTo(layer.group);
    renderOverlayCheckboxes();
  }

  async function loadWeather(eventId,epoch) {
    if(Date.now()<nextWeather)return;
    nextWeather=Date.now()+60000;
    try {
      const result=await api('/api/events/'+encodeURIComponent(eventId)+'/weather',{signal:AbortSignal.timeout(16000)});
      if(epoch!==generation)return;
      stations=result.stations;
      const radar=result.radar;
      if(radar?.status==='ok' && radar.time!==radarTime) {
        radarTime=radar.time;
        radarUrl=radar.url;
        weatherRadarLayer=window.L.tileLayer(radarUrl,{opacity:.45,maxNativeZoom:7,maxZoom:19,attribution:'RainViewer'});
        weatherKey='';
      }
      paint();
    } catch {if(epoch===generation)nextWeather=Date.now()+30000;}
  }

  async function loadAir(eventId, epoch) {
    if (airPending || Date.now() < nextAir) return;
    airPending = true;
    try {
      const result = await api(`/api/events/${encodeURIComponent(eventId)}/opensky`, {
        signal: AbortSignal.timeout(10000),
      });
      if (epoch !== generation) return;
      air = result;
    } catch {
      if (epoch !== generation) return;
      air = { status: 'unavailable', aircraft: [] };
    }
    if (epoch !== generation) return;
    nextAir = Date.now() + Math.max(4, air.retry_in || 60) * 1000;
    airPending = false;
    paint();
  }

  function drawAir() {
    const group = overlayGroups.flights.group;
    group?.clearLayers();
    overlayGroups.flights.count = flightEntities.length;
    if (!group) return;
    for (const item of flightEntities) {
      const icon = window.L.divIcon({
        className: 'air-symbol',
        html: `<span style="transform:rotate(${(item.heading ?? 0) - 90}deg)">${item.ground ? '◆' : item.heading == null ? '●' : '✈'}</span>`,
        iconSize: [24, 24],
      });
      const height = item.ground ? '地面' : item.altitude == null ? '高度未知' : `气压高度 ${Math.round(item.altitude)} m`;
      window.L.marker([item.latitude, item.longitude], { icon, title: item.callsign })
        .bindPopup(`<strong>${escapeHtml(item.callsign)}</strong> · ${height}<br>OpenSky · ICAO24 ${escapeHtml(item.uid)}<br>定位 ${clock(item.observed)} · 至 ${clock(item.expires)} 有效`)
        .addTo(group);
    }
  }

  function makeIcon(layerKey, callsign) {
    const cls = layerKey === 'outbound' ? 'outbound' : layerKey === 'friendly_pli' ? 'friendly'
      : layerKey === 'flights' ? 'flight'
      : layerKey === 'geochat' ? 'alert'
      : 'marker';
    const glyph = (callsign || 'T').replace(/^✈\s*/, '').slice(0, 1).toUpperCase();
    return window.L.divIcon({
      className: '',
      html: `<div class="tak-pin ${cls}"><span>${escapeHtml(glyph)}</span></div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      popupAnchor: [0, -12],
    });
  }

  function renderOverlayCheckboxes() {
    builtinList.replaceChildren();
    for (const [key, item] of Object.entries(overlayGroups)) {
      const row = document.createElement('div');
      row.className = 'tactical-layer-row';
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.dataset.overlay=key;
      box.type = 'checkbox';
      box.checked = item.visible;
      box.addEventListener('change', () => {
        item.visible = box.checked;
        try{localStorage.setItem('toc-layer-'+key,String(item.visible));}catch{}
        if (map && item.group) {
          if (item.visible) item.group.addTo(map);
          else map.removeLayer(item.group);
        }
      });
      const swatch = document.createElement('span');
      swatch.className = 'tactical-swatch';
      swatch.style.background = item.color;
      const name = document.createElement('span');
      name.className = 'tactical-layer-name';
      name.textContent = item.label;
      label.append(box, swatch, name);
      const count = document.createElement('span');
      count.className = 'tactical-layer-count';
      count.textContent = String(item.count);
      row.append(label, count);
      builtinList.append(row);
    }
  }

  const valid = item => Date.parse(item.time) <= Date.now() && Date.parse(item.stale) > Date.now();

  function inspect(uid) {
    const { data, selectedRef, eventId } = context();
    const task = data?.tasks.find(({ ref }) => ref.id === selectedRef?.id
      && ref.object_type === selectedRef.object_type && ref.ontology_id === selectedRef.ontology_id);
    transfers.tick();
    const pilot=context().bootstrap?.mode==='pilot';
    const links = task && !pilot ? taskLocations(task, eventId) : [];
    if (uid !== undefined) preferredUid = uid;
    const link = links.find(item => item.uid === preferredUid) || links[0];
    const point = link && mapState?.entities.find(item => item.uid === link.uid && item.layer === 'friendly_pli');
    field('route').hidden = context().role !== 'dispatcher';
    field('route').disabled=!config?.canPlan;
    field('route').title=field('route').disabled?'道路规划服务未配置':'选择起终点并规划路线';
    planner.observe(point && valid(point) ? point : null);
    field('task').textContent = task ? task.title : '任务定位';
    field('check').disabled = !task;
    field('evidence').textContent = !task ? '选择任务查看位置依据'
      : pilot && config?.transferContext ? '打开任务联动核对人员、车辆与位置'
      : !link ? '未绑定定位设备 · 需现场核实'
      : !point ? `${link.label} · 缺少位置观测`
      : !valid(point) ? `${link.label} · 位置已过期或时间无效`
      : `${link.label} · TAK 定位于 ${new Date(point.time).toLocaleString('zh-CN')}`;
    if (uid && point && valid(point) && map) {
      if (terrain) terrain.focus(point.latitude, point.longitude, 15);
      else { setMode('fused'); map.setView([point.latitude, point.longitude], 15); }
    }
  }

  function paint() {
    if (!visible) return;
    const now = Date.now() / 1000;
    const all = mapState?.entities || [];
    const current = all.filter(valid);
    field('observations').textContent = !mapState ? '现场观测未知'
      : `TAK · ${current.length} 有效 / ${all.length - current.length} 失效`;
    if (radarTime && (now - radarTime > 1200 || now < radarTime)) {
      if (weatherRadarLayer) overlayGroups.weather.group?.removeLayer(weatherRadarLayer);
      radarTime = 0;
    }
    if(map)renderWeatherStations();
    field('radar').textContent='天文台 · '+(overlayGroups.weather.count?overlayGroups.weather.count+' 站':'暂无实测')+
      (radarTime?' · 雷达 '+clock(radarTime):'');
    flightEntities = (air?.aircraft || []).filter(item => item.observed <= now && item.expires > now);
    const status = { disabled: '未启用', limited: '限流', unavailable: '同步失败' };
    const label = !air ? '待读取' : status[air.status] || (flightEntities.length
      ? `${flightEntities.length} 架 · ${clock(air.snapshot)}`
      : air.aircraft.length || now - air.snapshot >= 90 ? '已过期' : '未观测到');
    const airLabel = 'OpenSky · ' + label;
    if (field('air').textContent !== airLabel) field('air').textContent = airLabel;
    field('air').classList.toggle('fresh', flightEntities.length > 0);
    inspect();
    const items = [...current, ...(mapState?.outbound || []), ...localPoints];
    if (terrain) {
      const markers = items.filter(item => item.source !== 'outbound_cot'
        && overlayGroups[item.layer === 'alerts' ? 'geochat' : item.layer]?.visible)
        .map(item => ({ ...item, color: overlayGroups[item.layer]?.color || '#ffcb88' }));
      if (overlayGroups.flights.visible) markers.push(...flightEntities);
      if(overlayGroups.weather.visible)markers.push(...stations.filter(s=>s.expires*1000>Date.now()).map(s=>({...s,
        uid:'hko-'+s.callsign,layer:'weather',color:'#22d3ee'})));
      const routes = [];
      if(planner.geometry.previous)routes.push({positions:planner.geometry.previous,color:'#a35128'});
      function addGeometry(g, color) {
        if (!g) return;
        if (g.type === 'FeatureCollection') g.features.forEach(f => addGeometry(f.geometry, color));
        if (g.type === 'Feature') addGeometry(g.geometry, color);
        if (g.type === 'LineString' || g.type === 'Polygon') {
          const line = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates;
          routes.push({ color, positions: line.map(([lon,lat]) => [lat,lon]) });
        }
        if (g.type === 'Point') markers.push({ callsign: '标点', longitude: g.coordinates[0], latitude: g.coordinates[1], color });
      }
      if (overlayGroups.zones.visible) addGeometry(BUILTIN_ZONES, '#d2b5ff');
      for (const {visible,meta} of customLayers.values()) {
        if (visible && meta.kind !== 'xyz') addGeometry(meta.geojson, meta.color);
      }
      terrain.update({ items: markers, routes, radarUrl: radarTime && overlayGroups.weather.visible ? radarUrl : '' });
    }
    const next = JSON.stringify([items, flightEntities]);
    if (signature === next) return;
    signature = next;
    drawAir();
    renderEntities(items);
  }

  setInterval(() => { if (visible && !document.hidden) paint(); }, 1000);
  field('home').onclick = () => terrain ? terrain.focus(...DEFAULT_CENTER, 11) : map?.fitBounds([[22.18,113.82],[22.56,114.44]]);
  field('airport').onclick = () => terrain ? terrain.focus(22.31,113.92,13) : map?.setView([22.31, 113.92], 13);

  function renderEntities(items) {
    for (const key of ['friendly_pli', 'markers', 'geochat', 'outbound']) {
      overlayGroups[key].group?.clearLayers();
      overlayGroups[key].count = 0;
    }
    entityList.replaceChildren();
    const allItems = [...items, ...flightEntities];
    if (!allItems.length) {
      const empty = document.createElement('p');
      empty.className = 'tactical-empty-note';
      empty.textContent = '暂无实时目标。点击「标点 CoT」或导入图层添加态势要素。';
      entityList.append(empty);
      renderOverlayCheckboxes();
      return;
    }
    for (const item of items) {
      const groupKey = item.source === 'outbound_cot' ? 'outbound' : item.layer === 'alerts' ? 'geochat' : (overlayGroups[item.layer] ? item.layer : 'markers');
      overlayGroups[groupKey].count += 1;
      if (map && overlayGroups[groupKey].group) {
        const marker = window.L.marker([item.latitude, item.longitude], {
          icon: makeIcon(groupKey, item.callsign),
        });
        const badge = item.source === 'inbound_cot' ? `TAK · ${new Date(item.time).toLocaleString('zh-CN')}`
          : item.source === 'local' ? '本地标点'
          : `OTS 出站 · ${item.status || '状态未知'}`;
        marker.bindPopup(
          `<div class="tactical-popup-title">${escapeHtml(item.callsign)}</div>`
          + (item.remarks ? `<div>${escapeHtml(item.remarks)}</div>` : '')
          + `<div class="tactical-popup-meta">${escapeHtml(badge)}<br>${item.latitude.toFixed(5)}, ${item.longitude.toFixed(5)}</div>`,
        );
        marker.addTo(overlayGroups[groupKey].group);
      }
    }
    for (const item of allItems) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tactical-entity-btn';
      const title = document.createElement('span');
      title.textContent = item.source === 'outbound_cot' ? '出站记录 · ' + item.callsign : item.callsign;
      const meta = document.createElement('small');
      meta.textContent = item.observed ? `OpenSky · ${clock(item.observed)}` : `${item.latitude.toFixed(3)}, ${item.longitude.toFixed(3)}`;
      btn.append(title, meta);
      btn.addEventListener('click', () => {
        if (terrain) terrain.focus(item.latitude, item.longitude, 15);
        else if (map) map.flyTo([item.latitude, item.longitude], Math.max(map.getZoom(), 15), { duration: 0.45 });
      });
      entityList.append(btn);
    }
    renderOverlayCheckboxes();
  }

  function syncCustomLayers(serverLayers) {
    const keepIds = new Set(serverLayers.map((l) => l.id));
    for (const [id, entry] of customLayers.entries()) {
      if (!keepIds.has(id)) {
        if (map && entry.layer) map.removeLayer(entry.layer);
        customLayers.delete(id);
      }
    }
    for (const meta of serverLayers) {
      if (customLayers.has(meta.id)) continue;
      let mapLayer = null;
      if (map && typeof window.L !== 'undefined') {
        if (meta.kind === 'xyz' && meta.geojson?.url) {
          mapLayer = window.L.tileLayer(meta.geojson.url, {
            opacity: meta.opacity,
            maxZoom: 20,
            attribution: meta.name,
          }).addTo(map);
        } else {
          mapLayer = window.L.geoJSON(meta.geojson, {
            style: () => ({
              color: meta.color,
              weight: 2,
              opacity: meta.opacity,
              fillColor: meta.color,
              fillOpacity: Math.min(0.32, meta.opacity * 0.35),
            }),
            pointToLayer: (feature, latlng) => window.L.circleMarker(latlng, {
              radius: 6,
              color: '#0b0e14',
              weight: 1.5,
              fillColor: meta.color,
              fillOpacity: meta.opacity,
            }),
            onEachFeature: (feature, layer) => {
              const label = feature.properties?.name || feature.properties?.title || meta.name;
              const desc = feature.properties?.description ? `<div>${escapeHtml(feature.properties.description)}</div>` : '';
              layer.bindPopup(`<div class="tactical-popup-title">${escapeHtml(label)}</div>${desc}<div class="tactical-popup-meta">图层：${escapeHtml(meta.name)} (${meta.kind.toUpperCase()})</div>`);
            },
          }).addTo(map);
        }
      }
      customLayers.set(meta.id, { meta, layer: mapLayer, visible: true, opacity: meta.opacity });
    }
    renderCustomLayerList();
  }

  function renderCustomLayerList() {
    customList.replaceChildren();
    if (!customLayers.size) {
      const note = document.createElement('p');
      note.className = 'tactical-empty-note';
      note.textContent = '支持叠加 GeoJSON / KML / GPX / CSV 文件，或点击「+ 瓦片源」挂载任意 XYZ 在线地图层。';
      customList.append(note);
      return;
    }
    const isDispatcher = context().role === 'dispatcher';
    for (const [id, entry] of customLayers.entries()) {
      const card = document.createElement('div');
      card.className = 'tactical-custom-item';
      const top = document.createElement('div');
      top.className = 'tactical-custom-top';

      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = entry.visible;
      box.addEventListener('change', () => {
        entry.visible = box.checked;
        if (map && entry.layer) {
          if (entry.visible) entry.layer.addTo(map);
          else map.removeLayer(entry.layer);
        }
      });
      const swatch = document.createElement('span');
      swatch.className = 'tactical-swatch';
      swatch.style.background = entry.meta.color;
      const title = document.createElement('span');
      title.className = 'tactical-layer-name';
      title.textContent = `${entry.meta.name}`;
      label.append(box, swatch, title);

      const actions = document.createElement('div');
      actions.className = 'tactical-mini-actions';
      if (entry.meta.kind !== 'xyz') {
        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'tactical-mini-btn';
        zoomBtn.textContent = '定位';
        zoomBtn.addEventListener('click', () => {
          closeTerrain(false);
          if (map && entry.layer?.getBounds) {
            const bounds = entry.layer.getBounds();
            if (bounds.isValid()) map.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
          }
        });
        actions.append(zoomBtn);
      }

      if (isDispatcher) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'tactical-mini-btn danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', async () => {
          try {
            await api(`/api/events/${encodeURIComponent(context().eventId)}/tak/layers/${encodeURIComponent(id)}`, { method: 'DELETE' });
            showSuccess(`已移除图层「${entry.meta.name}」`);
            await refresh();
          } catch (err) {
            showError(err.message);
          }
        });
        actions.append(delBtn);
      }

      top.append(label, actions);

      const opacityRow = document.createElement('div');
      opacityRow.className = 'tactical-opacity-row';
      const opLabel = document.createElement('span');
      opLabel.textContent = `${entry.meta.kind.toUpperCase()} 透明度`;
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0.15';
      slider.max = '1';
      slider.step = '0.05';
      slider.value = String(entry.opacity);
      slider.addEventListener('input', () => {
        const val = Number(slider.value);
        entry.opacity = val;
        if (entry.layer?.setOpacity) entry.layer.setOpacity(val);
        else if (entry.layer?.setStyle) entry.layer.setStyle({ opacity: val, fillOpacity: Math.min(0.35, val * 0.35) });
      });
      opacityRow.append(opLabel, slider);
      card.append(top, opacityRow);
      customList.append(card);
    }
  }

  function closeTerrain(restore = true) {
    if (!terrainRequest) return;
    let view;
    if (restore && terrain) view = terrain.view();
    terrainRequest.abort();
    terrainRequest = terrain = null;
    eta.sync();
    showBaseStatus();
    terrainHost.hidden = true;
    root.classList.remove('terrain-enabled');
    toggleTerrain.textContent = '3D 地形';
    toggleTerrain.setAttribute('aria-pressed', 'false');
    if (map && view) map.setView(view.center, view.zoom, { animate: false });
  }

  toggleTerrain.onclick = async () => {
    if (terrainRequest) { closeTerrain(); return; }
    setMode('fused');
    if (dropMode) dropPointBtn.click();
    const request = new AbortController();
    terrainRequest = request;
    eta.sync();
    showBaseStatus();
    terrainHost.hidden = false;
    terrainHost.textContent = '正在加载三维地形…';
    root.classList.add('terrain-enabled');
    toggleTerrain.textContent = '返回 2D';
    toggleTerrain.setAttribute('aria-pressed', 'true');
    function failed() {
      if (request.signal.aborted) return;
      closeTerrain(false);
      setToast('三维地图加载失败，已返回二维地图。请检查网络及 WebGL 2 支持。');
    }
    try {
      const { openTerrain } = await import('./terrain.js');
      if (request.signal.aborted) return;
      const c = map?.getCenter();
      const layer = await openTerrain(terrainHost, {
        center: c ? [c.lat,c.lng] : DEFAULT_CENTER, zoom: map?.getZoom() || DEFAULT_ZOOM,
        street:Boolean(config?.atlas), onPick: planner.pick, signal: request.signal, onError: () => queueMicrotask(failed),
      });
      if (request.signal.aborted) return;
      terrain = layer;
      terrain.setRoute(planner.geometry);
      paint();
    } catch (err) {
      if (!request.signal.aborted) console.error('Terrain unavailable', err);
      failed();
    }
  };

  function setMode(nextMode) {
    if (nextMode === 'ots') closeTerrain();
    mode = nextMode;
    eta.sync();
    showBaseStatus();
    modeButtons.forEach((btn) => btn.classList.toggle('active', btn.dataset.tacticalMode === mode));
    const showOts = mode === 'ots';
    otsFrame.hidden = !showOts;
    if (showOts && mapState?.ots_map_url && !otsFrame.src) {
      otsFrame.src = mapState.ots_map_url;
    }
    if (!showOts && map) setTimeout(() => map.invalidateSize(), 60);
  }

  function reset() {
    closeTerrain(false);
    planner.reset();
    generation++;
    loading = airPending = false;
    mapState = air = null;
    preferredUid = signature = undefined;
    nextAir = nextWeather = 0;
    stations=[];
    config=null;
    reviews.configure(false);
    transfers.configure(null);
    baseEpoch++;
    localPoints = [];
    flightEntities = [];
    drawAir();
    renderEntities([]);
    syncCustomLayers([]);
    pendingLatLng = null;
    dropMode = false;
    pointDialog.close();
    xyzDialog.close();
    canvas.classList.remove('drop-mode');
    dropPointBtn.classList.remove('active');
    setToast('');
    setMode('fused');
    otsFrame.removeAttribute('src');
    otsOpenLink.removeAttribute('href');
    otsPill.textContent = '等待同步';
    map?.closePopup();
    map?.setView(DEFAULT_CENTER, DEFAULT_ZOOM, { animate: false });
  }

  async function refresh() {
    const eventId = context().eventId;
    if (!eventId || !visible) return;
    ensureMap();
    paint();
    const epoch = generation;
    loadAir(eventId, epoch);
    loadWeather(eventId,epoch);
    if (loading) return;
    loading = true;
    try {
      const next = await api(`/api/events/${encodeURIComponent(eventId)}/tak/map-state`, {
        signal: AbortSignal.timeout(8000),
      });
      if (epoch !== generation) return;
      mapState = next;
      otsPill.textContent = next.configured ? 'TAK 已配置' : 'TAK 未配置';
      if (next.ots_map_url) otsOpenLink.href = next.ots_map_url;
      if (mode === 'ots') setMode(mode);
      syncCustomLayers(next.layers || []);
    } catch {
      if (epoch !== generation) return;
      mapState = null;
      otsPill.textContent = 'TAK 同步失败';
      syncCustomLayers([]);
    } finally {
      if (epoch === generation) {
        loading = false;
        paint();
      }
    }
  }

  modeButtons.forEach((btn) => btn.addEventListener('click', () => {
    closeTerrain();
    setMode(btn.dataset.tacticalMode);
  }));

  function setPanelState(collapsed) {
    toggleLayersBtn.textContent='图层';
    toggleLayersBtn.setAttribute('aria-expanded',String(!collapsed));
  }
  root.querySelector('#close-layers').onclick=()=>toggleLayersBtn.click();
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!stage.classList.contains('layers-collapsed'))toggleLayersBtn.click();
  });
  toggleLayersBtn?.addEventListener('click', () => {
    const collapsed = stage.classList.toggle('layers-collapsed');
    setPanelState(collapsed);
    if (map) setTimeout(() => map.invalidateSize(), 60);
  });

  dropPointBtn?.addEventListener('click', () => {
    if (!dropMode) planner.reset();
    dropMode = !dropMode;
    dropPointBtn.classList.toggle('active', dropMode);
    canvas.classList.toggle('drop-mode', dropMode);
    setToast(dropMode ? '标点模式已开启：请在地图上点击目标位置下发 CoT 标点' : '');
  });

  pointCancel?.addEventListener('click', () => pointDialog.close());

  pointForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingLatLng) return;
    const title = pointTitle.value.trim();
    if (!title) return;
    const { lat, lng } = pendingLatLng;
    pointDialog.close();
    dropMode = false;
    dropPointBtn.classList.remove('active');
    canvas.classList.remove('drop-mode');

    const eventId = context().eventId;
    if (mapState?.configured && context().role === 'dispatcher') {
      try {
        const res = await api(`/api/events/${encodeURIComponent(eventId)}/tak/points`, {
          method: 'POST',
          body: JSON.stringify({
            request_id: makeUuid(),
            title,
            latitude: Number(lat.toFixed(6)),
            longitude: Number(lng.toFixed(6)),
          }),
        });
        showSuccess(`CoT 标点「${title}」（${res.status}）`);
        setToast(`CoT ${res.status} · ${res.cot_uid}`);
        await refresh();
      } catch (err) {
        showError(err.message);
      }
    } else {
      localPoints.unshift({
        uid: `local-${Date.now()}`,
        source: 'local',
        layer: 'markers',
        callsign: title,
        remarks: '本地标点 · 未发送',
        latitude: Number(lat.toFixed(6)),
        longitude: Number(lng.toFixed(6)),
      });
      setToast(`已在本地标注「${title}」`);
      paint();
    }
  });

  importLayerBtn?.addEventListener('click', () => {
    if (context().role !== 'dispatcher') {
      showError('请切换为指挥员身份后导入战术图层');
      return;
    }
    importInput.click();
  });

  importInput?.addEventListener('change', async () => {
    const epoch = generation;
    const files = [...(importInput.files || [])];
    importInput.value = '';
    if (!files.length) return;
    let lastId = null;
    for (const file of files) {
      try {
        const text = await file.text();
        if (epoch !== generation) return;
        const lower = file.name.toLowerCase();
        const kind = lower.endsWith('.kml') ? 'kml'
          : lower.endsWith('.gpx') ? 'gpx'
          : lower.endsWith('.csv') ? 'csv'
          : 'geojson';
        const geojson = kind === 'kml' ? parseKmlToGeoJson(text)
          : kind === 'gpx' ? parseGpxToGeoJson(text)
          : kind === 'csv' ? parseCsvToGeoJson(text)
          : JSON.parse(text);
        const name = file.name.replace(/\.(geo)?json$|\.(kml|gpx|csv)$/i, '').slice(0, 80) || '自定义图层';
        const color = layerColorInput?.value || '#f0be84';
        const created = await api(`/api/events/${encodeURIComponent(context().eventId)}/tak/layers`, {
          method: 'POST',
          body: JSON.stringify({ name, kind, color, opacity: 0.85, geojson }),
        });
        if (epoch !== generation) return;
        lastId = created.id;
        showSuccess(`已导入 ${kind.toUpperCase()} 图层「${created.name}」`);
      } catch (err) {
        showError(`导入 ${file.name} 失败：${err.message}`);
      }
    }
    await refresh();
    if (lastId) {
      const entry = customLayers.get(lastId);
      if (map && entry?.layer?.getBounds) {
        const b = entry.layer.getBounds();
        if (b.isValid()) map.fitBounds(b, { padding: [28, 28], maxZoom: 16 });
      }
    }
  });

  addXyzBtn?.addEventListener('click', () => {
    if (context().role !== 'dispatcher') {
      showError('请切换为指挥员身份后添加瓦片源');
      return;
    }
    if (xyzDialog && !xyzDialog.open) xyzDialog.showModal();
    xyzName?.focus();
  });

  xyzCancel?.addEventListener('click', () => xyzDialog?.close());

  xyzForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = xyzName.value.trim();
    const url = xyzUrl.value.trim();
    if (!name || !url) return;
    try {
      await api(`/api/events/${encodeURIComponent(context().eventId)}/tak/layers`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          kind: 'xyz',
          color: layerColorInput?.value || '#38bdf8',
          opacity: 0.75,
          geojson: { type: 'TileLayer', url },
        }),
      });
      xyzDialog.close();
      xyzName.value = '';
      xyzUrl.value = '';
      showSuccess(`已挂载在线瓦片图层「${name}」`);
      await refresh();
    } catch (err) {
      showError(err.message);
    }
  });

  refreshBtn?.addEventListener('click', () => refresh());

  function setVisible(nextVisible, { collapseLayers = false } = {}) {
    visible = Boolean(nextVisible);
    root.hidden = !visible;
    eta.sync();
    if (!visible) { transfers.hide(); reviews.dismiss(); closeTerrain(); }
    if (visible) {
      if (collapseLayers) setMode('fused');
      stage.classList.add('layers-collapsed');
      setPanelState(true);
      if(ensureMap() && !config && context().eventId)configureBase();
      setTimeout(() => map?.invalidateSize(), 80);
      refresh();
    }
  }

  async function preview(focus) {
    if (!visible || terrainRequest) return;
    await toggleTerrain.onclick();
    if (!terrain) return;
    if (focus === 'peak') {
      terrainHost.querySelector('[data-tool=peak]').click();
      terrainHost.querySelector('[data-tool=contours]').click();
    } else if (focus === 'airport' && context().role === 'dispatcher') {
      routePanel.querySelector('[data-route=example]').click();
    }
  }
  return { refresh, setVisible, inspect, reset, preview };
}
