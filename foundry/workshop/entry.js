// Trusted local bundle. The map uses only installed HK tiles and no external imagery.
const geoRoot = '/workbench/geo/';
let engine;
function loadGlobe() {
  if (engine) return engine;
  window.CESIUM_BASE_URL = geoRoot + 'cesium/';
  engine = new Promise((resolve,reject)=>{
    const script = document.createElement('script');
    script.src = window.CESIUM_BASE_URL + 'Cesium.js';
    script.onload = () => {
      // Use the version-matched same-origin ESM Worker files, not inline blob importScripts.
      delete window.CESIUM_WORKERS;
      resolve(window.Cesium);
    };
    script.onerror = reject;
    document.head.append(script);
  });
  return engine;
}
function card(row, select) {
  const item = document.createElement('button');
  item.type = 'button';
  item.dataset.object = row.ref.id;
  item.textContent = row.fields.label + ' · v' + row.revision;
  item.onclick = () => select(row.ref.id);
  return item;
}
function dispatch(host, {select}) {
  host.classList.add('toc-dispatch');
  let selected;
  function highlight(id) {
    selected = id;
    for (const node of host.children) node.setAttribute('aria-pressed',node.dataset.object === id);
  }
  return {
    select:highlight,
    update(rows) {
      host.replaceChildren(...rows.map(row=>{
        const node = card(row,select);
        const status = {assigned:'待接单',acknowledged:'已接单',completed:'已完成',declined:'无法响应',cancelled:'已取消'};
        node.textContent += '　' + (status[row.fields.status] || row.fields.status) + '　' + (row.fields.vehicle || '待派车');
        return node;
      }));
      highlight(selected);
    },
  };
}
function spatial(host, {signal,select}) {
  host.classList.add('toc-spatial');
  const canvas = document.createElement('div');
  const controls = document.createElement('div');
  controls.className = 'toc-dispatch';
  const status = document.createElement('small');
  status.textContent = '加载本地香港地形…';
  host.replaceChildren(canvas, controls, status);
  let viewer, C, rows = [], selected, labels;
  const center = id => {
    selected = id;
    for (const node of controls.children) node.setAttribute('aria-pressed',node.dataset.object === id);
    const target = rows.find(row=>row.ref.id===id);
    if (!target || !viewer) return;
    const {lon,lat} = target.fields;
    const camera = viewer.scene.camera;
    camera.lookAt(C.Cartesian3.fromDegrees(lon,lat),new C.HeadingPitchRange(0,-0.85,12500));
    camera.lookAtTransform(C.Matrix4.IDENTITY);
    viewer.scene.requestRender();
  };
  function draw() {
    if (!labels) return;
    labels.removeAll();
    for (const {ref,fields} of rows) labels.add({
      position:C.Cartesian3.fromDegrees(fields.lon,fields.lat),id:ref.id,text:fields.label,
      font:'15px sans-serif',heightReference:C.HeightReference.CLAMP_TO_GROUND,
      showBackground:true,disableDepthTestDistance:Infinity,
    });
    viewer.scene.requestRender();
  }
  async function mount() {
    const [lib,manifest] = await Promise.all([loadGlobe(),fetch(geoRoot + 'hk/index.json',{signal}).then(r=>r.json())]);
    if(signal.aborted) return;
    C = lib;
    const tiles = new Set(manifest.tiles);
    const cache = new Map();
    async function tile(key) {
      const response = await fetch(geoRoot+'hk/'+key+'.png',{signal});
      if (!response.ok) throw Error('Missing grid');
      const image = await createImageBitmap(await response.blob(),{colorSpaceConversion:'none'});
      const ctx = new OffscreenCanvas(256,256).getContext('2d');
      ctx.drawImage(image,0,0);
      image.close();
      return ctx.getImageData(0,0,256,256).data;
    }
    const terrainProvider = new C.CustomHeightmapTerrainProvider({
      width:65,height:65,tilingScheme:new C.WebMercatorTilingScheme(),
      async callback(x,y,level) {
        const z = Math.min(15,Math.max(0,level-2));
        const scale = 2**(level-z);
        const key = [z,Math.floor(x/scale),Math.floor(y/scale)].join('/');
        const result = new Float32Array(65*65);
        if (!tiles.has(key)) return result;
        if (!cache.has(key)) {
          if (cache.size>=96) cache.delete(cache.keys().next().value);
          cache.set(key,tile(key));
        }
        try {
          const pixels = await cache.get(key);
          for(let i=0;i<result.length;i++){
            const u=Math.min(255,Math.floor((x%scale+(i%65)/64)*256/scale));
            const v=Math.min(255,Math.floor((y%scale+Math.floor(i/65)/64)*256/scale));
            const k=4*(v*256+u);
            result[i]=pixels[k]*256+pixels[k+1]+pixels[k+2]/256-32768;
          }
        } catch { if(!signal.aborted) status.textContent='部分网格不可用，空白区不代表真实海拔'; }
        return result;
      },
    });
    viewer = new C.CesiumWidget(canvas,{terrainProvider,baseLayer:false,requestRenderMode:true,
      maximumRenderTimeChange:Infinity,skyBox:false,skyAtmosphere:false,targetFrameRate:30,showRenderLoopErrors:false});
    const scene = viewer.scene;
    labels=scene.primitives.add(new C.LabelCollection({scene}));
    scene.globe.baseColor=C.Color.fromCssColorString('#295364');
    scene.globe.material=C.Material.fromType('ElevationContour',{spacing:50,width:1.4,color:C.Color.fromCssColorString('#93dec4')});
    viewer.screenSpaceEventHandler.setInputAction(({position})=>{
      const id=scene.pick(position)?.id;
      if (id) select(id);
    },C.ScreenSpaceEventType.LEFT_CLICK);
    const resize=new ResizeObserver(()=>{if(!signal.aborted){viewer.resize();scene.requestRender();}});
    resize.observe(canvas);
    signal.addEventListener('abort',()=>resize.disconnect(),{once:true});
    status.textContent='香港地政总署 · 5 m 高程网格 · HKPD · 50 m 等高线 · 香港以外无地形';
    draw();
    center(selected || rows[0]?.ref.id);
  }
  function dispose() {
    if (viewer && !viewer.isDestroyed()) viewer.destroy();
    viewer = labels = null;
  }
  signal.addEventListener('abort',dispose,{once:true});
  mount().catch(error=>{console.error(error.message);dispose(); if(!signal.aborted) status.textContent='本地地形或 WebGL 不可用，请使用地点列表';});
  return {select:center,update(items) {
    rows=items.filter(r=>Number.isFinite(r.fields.lat)&&Number.isFinite(r.fields.lon));
    controls.replaceChildren(...rows.map(row=>card(row,select)));
    for (const node of controls.children) node.setAttribute('aria-pressed',node.dataset.object===selected);
    draw();
  }};
}
startWorkbench({widgets:new Map([['geospatial',spatial],['dispatch',dispatch]])});
