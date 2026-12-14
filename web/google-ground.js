// Keep the official renderer and its attribution intact. Leaflet owns the shared viewport.
let sdk;
function load(key, failed) {
  if (sdk) return sdk;
  sdk = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(reject, 14000);
    window.gm_authFailure = () => { reject(); failed(); };
    window.tocMapReady = () => { clearTimeout(timer); resolve(window.google.maps); };
    script.async = true;
    script.onerror = reject;
    script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
      key, loading:'async', callback:'tocMapReady', language:'zh-HK', region:'HK', v:'quarterly'
    });
    document.head.append(script);
  });
  return sdk;
}

export function googleGround(element, map, failed) {
  let view, traffic, visible=false, ticket=0;
  const camera=()=>({center:map.getCenter(),zoom:map.getZoom(),tilt:0,heading:0});
  const sync=()=>{ if(visible && view)view.moveCamera(camera()); };
  map.on('move zoom resize',sync);
  function hide() {
    ++ticket;
    visible=false;
    traffic?.setMap(null);
    element.hidden=true;
    element.parentElement.classList.remove('using-google');
  }
  async function show(key, type, withTraffic) {
    const current=++ticket;
    const maps=await load(key,failed);
    if(current!==ticket)return false;
    element.hidden=false;
    if (!view) {
      view=new maps.Map(element,{...camera(),mapTypeId:type,renderingType:maps.RenderingType.RASTER,
        disableDefaultUI:true,keyboardShortcuts:false,gestureHandling:'none',clickableIcons:false,
        isFractionalZoomEnabled:false,backgroundColor:'#d5e5ea'});
      traffic=new maps.TrafficLayer();
    } else {
      maps.event.trigger(view,'resize');
      view.setMapTypeId(type);
    }
    visible=true;
    sync();
    traffic.setMap(withTraffic?view:null);
    element.parentElement.classList.add('using-google');
    return true;
  }
  return {hide,show,toggle:value=>traffic?.setMap(value&&visible?view:null)};
}
