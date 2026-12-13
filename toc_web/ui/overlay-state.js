// Saved preferences contain only visibility and opacity, never a camera or contact.
const defaults={tak:true,sites:true,route:true,sky:true,weather:true,forecast:true,radar:true,streetLabels:true,labels:true};
export const initialOpacity={tak:1,sites:1,route:.95,sky:.95,weather:.9,forecast:.62,radar:.48};
export function restoreLayers(raw) {
  const layers={...defaults},opacity={...initialOpacity};
  for(const k of Object.keys(layers)) if(typeof raw?.layers?.[k]==='boolean')layers[k]=raw.layers[k];
  for(const k of Object.keys(opacity)) {
    const n=raw?.opacity?.[k];
    if(Number.isFinite(n) && n>=0 && n<=1) opacity[k]=n;
  }
  return {layers,opacity,street:raw?.street!==false};
}
export function preset(name) {
  const sets={all:['route','sites','tak','weather','sky','radar'],traffic:['route','sites','tak','sky'],
    weather:['weather','forecast','radar','sites'],clear:[]};
  return Object.fromEntries(Object.keys(initialOpacity).map(k=>[k,sets[name].includes(k)]));
}
export function freshPoints(points,now) {
  return (points||[]).filter(item=>Number.isFinite(item.observed)&&item.observed<=now &&
    Number.isFinite(item.expires)&&now<item.expires && Number.isFinite(item.latitude)&&
    Number.isFinite(item.longitude)&&Math.abs(item.latitude)<=90&&Math.abs(item.longitude)<=180);
}
export function activeRadar(frame,now) {
  return frame?.status==='ok' && frame.time<=now && now-frame.time<1200 ? frame.url||'':'';
}
