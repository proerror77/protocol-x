const DEFAULT_CENTER = [22.365, 114.08];
const DEFAULT_ZOOM = 11;

const BASEMAPS = {
  dark: {
    label: '暗色战术',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    overlayUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri Dark Gray Canvas',
    maxZoom: 16,
  },
  google_hybrid: {
    label: 'Google 卫星混合',
    url: 'https://mt{s}.google.com/vt/lyrs=y&hl=zh-CN&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; Google Maps',
    maxZoom: 20,
  },
  google_traffic: {
    label: 'Google 实时路况',
    url: 'https://mt{s}.google.com/vt/lyrs=m,traffic&hl=zh-CN&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; Google Maps Live Traffic',
    maxZoom: 20,
  },
  google_sat: {
    label: 'Google 卫星',
    url: 'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; Google Satellite',
    maxZoom: 20,
  },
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

const WEATHER_STATIONS = [
  { id: 'hko-hkg', name: '赤鱲角机场气象站 (HKO)', lat: 22.3094, lon: 113.9219, role: '机场能见度 / 风切变监测' },
  { id: 'hko-fanling', name: '上水 / 粉岭气象站 (HKO)', lat: 22.5012, lon: 114.1255, role: '球场风速 / 雷雨预警' },
  { id: 'hko-shatin', name: '沙田通道气象站 (HKO)', lat: 22.4025, lon: 114.2100, role: '吐露港沿线能见度' },
  { id: 'hko-hq', name: '香港天文台总部 (HKO)', lat: 22.3019, lon: 114.1742, role: '全港气象基准站' },
];

const DEMO_UNIT_ANCHORS = [
  [22.3135, 113.9348],
  [22.4968, 114.1195],
  [22.3562, 114.0725],
  [22.4210, 114.1420],
];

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

export function createTacticalMap({ api, context, showSuccess, showError }) {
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
  let activeBasemapKey = 'dark';
  let activeTileLayer = null;
  let activeTileOverlay = null;
  let weatherRadarLayer = null;
  let weatherRadarTimestamp = 0;
  let mode = 'fused';
  let dropMode = false;
  let pendingLatLng = null;
  let mapState = null;
  let flightEntities = [];
  let localPoints = [];
  let visible = false;

  const overlayGroups = {
    friendly_pli: { label: '人员 / 车辆 / 友方 PLI', color: '#34d399', visible: true, group: null, count: 0 },
    flights: { label: '实时航班到港 (HKG)', color: '#38bdf8', visible: true, group: null, count: 0 },
    weather: { label: '实时气象雷达 + 天文台', color: '#22d3ee', visible: true, group: null, count: WEATHER_STATIONS.length },
    markers: { label: '任务标点 / CoT 点位', color: '#f0be84', visible: true, group: null, count: 0 },
    geochat: { label: 'CoT 通联 / 告警', color: '#f87171', visible: true, group: null, count: 0 },
    zones: { label: '场地与机场参考围栏', color: '#a78bfa', visible: true, group: null, count: BUILTIN_ZONES.features.length },
  };
  const customLayers = new Map();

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
      zoomControl: true,
      preferCanvas: true,
    });
    setBasemap(activeBasemapKey);
    for (const key of Object.keys(overlayGroups)) {
      overlayGroups[key].group = L.layerGroup().addTo(map);
    }
    renderZones();
    renderWeatherStations();
    loadWeatherRadar();
    map.on('mousemove', (e) => {
      telemetry.textContent = `LAT ${e.latlng.lat.toFixed(5)}  LON ${e.latlng.lng.toFixed(5)}  Z${map.getZoom()}`;
    });
    map.on('zoomend', () => {
      const c = map.getCenter();
      telemetry.textContent = `LAT ${c.lat.toFixed(5)}  LON ${c.lng.toFixed(5)}  Z${map.getZoom()}`;
    });
    map.on('click', (e) => {
      if (!dropMode) return;
      pendingLatLng = e.latlng;
      pointCoords.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
      pointTitle.value = '';
      if (pointDialog && !pointDialog.open) pointDialog.showModal();
      pointTitle.focus();
    });
    renderBasemapControls();
    return true;
  }

  function setBasemap(key) {
    if (!map || !BASEMAPS[key]) return;
    activeBasemapKey = key;
    if (activeTileLayer) map.removeLayer(activeTileLayer);
    if (activeTileOverlay) {
      map.removeLayer(activeTileOverlay);
      activeTileOverlay = null;
    }
    const cfg = BASEMAPS[key];
    activeTileLayer = window.L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      ...(cfg.subdomains ? { subdomains: cfg.subdomains } : {}),
    }).addTo(map);
    if (cfg.overlayUrl) {
      activeTileOverlay = window.L.tileLayer(cfg.overlayUrl, {
        maxZoom: cfg.maxZoom,
        opacity: 0.85,
      }).addTo(map);
    }
    renderBasemapControls();
  }

  function renderBasemapControls() {
    basemapContainer.replaceChildren();
    for (const [key, cfg] of Object.entries(BASEMAPS)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tactical-basemap-btn${key === activeBasemapKey ? ' active' : ''}`;
      btn.textContent = cfg.label;
      btn.addEventListener('click', () => setBasemap(key));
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
    const group = overlayGroups.weather.group;
    if (!group || typeof window.L === 'undefined') return;
    for (const st of WEATHER_STATIONS) {
      const marker = window.L.circleMarker([st.lat, st.lon], {
        radius: 5,
        color: '#0b0e14',
        weight: 1.5,
        fillColor: '#22d3ee',
        fillOpacity: 0.9,
      });
      marker.bindPopup(
        `<div class="tactical-popup-title">${escapeHtml(st.name)}</div>`
        + `<div>${escapeHtml(st.role)}</div>`
        + `<div class="tactical-popup-meta">气象观测站 · ${st.lat.toFixed(4)}, ${st.lon.toFixed(4)}</div>`,
      );
      marker.addTo(group);
    }
  }

  async function loadWeatherRadar() {
    if (!map || typeof window.L === 'undefined') return;
    if (Date.now() - weatherRadarTimestamp < 300_000 && weatherRadarLayer) return;
    try {
      const resp = await fetch('https://api.rainviewer.com/public/weather-maps.json');
      if (!resp.ok) return;
      const data = await resp.json();
      const latest = data?.radar?.past?.[data.radar.past.length - 1];
      if (!latest?.path) return;
      weatherRadarTimestamp = Date.now();
      const radarUrl = `${data.host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`;
      if (weatherRadarLayer && overlayGroups.weather.group) {
        overlayGroups.weather.group.removeLayer(weatherRadarLayer);
      }
      weatherRadarLayer = window.L.tileLayer(radarUrl, {
        opacity: 0.48,
        maxNativeZoom: 7,
        maxZoom: 18,
        attribution: '&copy; RainViewer Radar',
      });
      if (overlayGroups.weather.group) {
        weatherRadarLayer.addTo(overlayGroups.weather.group);
      }
    } catch {
      // Offline or rate-limited; keep HKO station markers silently.
    }
  }

  async function loadFlightsLayer(eventId) {
    const group = overlayGroups.flights.group;
    if (!group || typeof window.L === 'undefined') return;
    try {
      const res = await api(`/api/events/${encodeURIComponent(eventId)}/flights/arrivals`);
      const rows = (res?.arrivals || []).slice(0, 14);
      group.clearLayers();
      flightEntities = [];
      rows.forEach((f, idx) => {
        const angle = (idx / Math.max(rows.length, 1)) * Math.PI * 1.4 - 0.5;
        const radius = f.status === 'at_gate' ? 0.008 : f.status === 'landed' ? 0.018 : 0.045 + (idx % 3) * 0.018;
        const lat = 22.309 + Math.sin(angle) * radius;
        const lon = 113.918 + Math.cos(angle) * radius * 1.15;
        const code = f.flight || f.callsign || `FLT-${idx + 1}`;
        const statusLabel = { at_gate: '已到达机位', landed: '已落地', estimated: '预计到达', delayed: '延误', cancelled: '取消' }[f.status] || f.status || '到港';
        flightEntities.push({
          uid: `flight-${code}`,
          source: 'flight',
          layer: 'flights',
          callsign: `✈ ${code}`,
          remarks: `${f.origin || ''} · ${statusLabel}${f.baggage ? ` · 转盘 ${f.baggage}` : ''}`,
          latitude: lat,
          longitude: lon,
        });
        const icon = window.L.divIcon({
          className: '',
          html: `<div class="tak-pin flight"><span>✈</span></div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        });
        const marker = window.L.marker([lat, lon], { icon });
        marker.bindPopup(
          `<div class="tactical-popup-title">✈ ${escapeHtml(code)} · ${escapeHtml(statusLabel)}</div>`
          + `<div>始发：${escapeHtml(f.origin || '—')} · 预计：${escapeHtml(f.estimated || f.scheduled || '—')}</div>`
          + `<div class="tactical-popup-meta">到港厅：${escapeHtml(f.hall || '—')} · 转盘：${escapeHtml(f.baggage || '—')}</div>`,
        );
        marker.addTo(group);
      });
      overlayGroups.flights.count = flightEntities.length;
    } catch {
      overlayGroups.flights.count = 0;
    }
  }

  function makeIcon(layerKey, callsign) {
    const cls = layerKey === 'friendly_pli' ? 'friendly'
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
      box.type = 'checkbox';
      box.checked = item.visible;
      box.addEventListener('change', () => {
        item.visible = box.checked;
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

  function deriveTaskEntities() {
    const tasks = context().data?.tasks || [];
    return tasks.slice(0, 8).map((task, idx) => {
      const [lat, lon] = DEMO_UNIT_ANCHORS[idx % DEMO_UNIT_ANCHORS.length];
      return {
        uid: `task-${task.ref.id}`,
        source: 'task',
        layer: 'friendly_pli',
        callsign: `${task.owner || '现场'} · ${task.resource_label || task.title}`,
        remarks: `${task.title}（${task.status_label || task.status}）`,
        latitude: lat + (idx >= 4 ? 0.004 : 0),
        longitude: lon + (idx >= 4 ? 0.004 : 0),
      };
    });
  }

  function renderEntities(items) {
    for (const key of ['friendly_pli', 'markers', 'geochat']) {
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
      const groupKey = item.layer === 'alerts' ? 'geochat' : (overlayGroups[item.layer] ? item.layer : 'markers');
      overlayGroups[groupKey].count += 1;
      if (map && overlayGroups[groupKey].group) {
        const marker = window.L.marker([item.latitude, item.longitude], {
          icon: makeIcon(groupKey, item.callsign),
        });
        const badge = item.source === 'inbound_cot' ? 'OTS 入站 CoT'
          : item.source === 'task' ? '调度任务 / 人员车辆'
          : item.source === 'local' ? '本地标点'
          : `OTS 出站 · ${item.status || '已发送'}`;
        marker.bindPopup(
          `<div class="tactical-popup-title">${escapeHtml(item.callsign)}</div>`
          + (item.remarks ? `<div>${escapeHtml(item.remarks)}</div>` : '')
          + `<div class="tactical-popup-meta">${escapeHtml(badge)}<br>${item.latitude.toFixed(5)}, ${item.longitude.toFixed(5)}</div>`,
        );
        marker.addTo(overlayGroups[groupKey].group);
      }
    }
    for (const item of allItems.slice(0, 24)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tactical-entity-btn';
      const title = document.createElement('span');
      title.textContent = item.callsign;
      const meta = document.createElement('small');
      meta.textContent = `${item.latitude.toFixed(3)}, ${item.longitude.toFixed(3)}`;
      btn.append(title, meta);
      btn.addEventListener('click', () => {
        if (map) map.flyTo([item.latitude, item.longitude], Math.max(map.getZoom(), 15), { duration: 0.45 });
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

  function setMode(nextMode) {
    mode = nextMode;
    modeButtons.forEach((btn) => btn.classList.toggle('active', btn.dataset.tacticalMode === mode));
    const showOts = mode === 'ots';
    otsFrame.hidden = !showOts;
    if (showOts && mapState?.ots_map_url && !otsFrame.src) {
      otsFrame.src = mapState.ots_map_url;
    }
    if (!showOts && map) setTimeout(() => map.invalidateSize(), 60);
  }

  async function refresh() {
    const eventId = context().eventId;
    if (!eventId || !visible) return;
    ensureMap();
    try {
      const [nextState] = await Promise.all([
        api(`/api/events/${encodeURIComponent(eventId)}/tak/map-state`),
        loadFlightsLayer(eventId),
        loadWeatherRadar(),
      ]);
      mapState = nextState;
      otsPill.classList.toggle('connected', Boolean(mapState.configured));
      const host = mapState.ots_host || '47.238.64.250';
      otsPill.textContent = mapState.configured
        ? `香港 OTS 已连接 · ${mapState.recipient_uid}`
        : `香港 OTS · ${host}`;
      if (mapState.ots_map_url) otsOpenLink.href = mapState.ots_map_url;
      const combined = [...deriveTaskEntities(), ...mapState.entities, ...mapState.outbound, ...localPoints];
      renderEntities(combined);
      syncCustomLayers(mapState.layers || []);
    } catch (err) {
      setToast(`同步态势失败：${err.message}`);
    }
  }

  modeButtons.forEach((btn) => btn.addEventListener('click', () => setMode(btn.dataset.tacticalMode)));

  toggleLayersBtn?.addEventListener('click', () => {
    const collapsed = stage.classList.toggle('layers-collapsed');
    toggleLayersBtn.textContent = collapsed ? '展开图层' : '隐藏图层';
    if (map) setTimeout(() => map.invalidateSize(), 60);
  });

  dropPointBtn?.addEventListener('click', () => {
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
        showSuccess(`已推送 CoT 标点「${title}」到香港 OpenTAKServer（${res.status}）`);
        setToast(`CoT 已发送：${res.cot_uid}`);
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
        remarks: '本地标点（配置 OPS_TAK_* 后自动推送至香港 OpenTAKServer）',
        latitude: Number(lat.toFixed(6)),
        longitude: Number(lng.toFixed(6)),
      });
      setToast(`已在本地标注「${title}」`);
      renderEntities([...deriveTaskEntities(), ...(mapState?.entities || []), ...(mapState?.outbound || []), ...localPoints]);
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
    const files = [...(importInput.files || [])];
    importInput.value = '';
    if (!files.length) return;
    let lastId = null;
    for (const file of files) {
      try {
        const text = await file.text();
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
    if (visible) {
      stage.classList.toggle('layers-collapsed', Boolean(collapseLayers));
      if (toggleLayersBtn) toggleLayersBtn.textContent = collapseLayers ? '展开图层' : '隐藏图层';
      ensureMap();
      setTimeout(() => map?.invalidateSize(), 80);
      refresh();
    }
  }

  return { refresh, setVisible };
}
