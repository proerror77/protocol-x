// The host owns its position and map state. Keep all controls mounted while feeds refresh.
const overlays=[
  ['tak','现场人员','TAK 演练','#ffcb79','M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2'],
  ['sites','任务地点','Foundry','#edf6ff','M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM9 9a3 3 0 1 0 6 0 3 3 0 1 0-6 0'],
  ['route','驾驶路线','OSRM','#76f6d9','M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0M9 18h7a3 3 0 0 0 0-6H8a3 3 0 0 1 0-6h7'],
  ['sky','航空观测','OpenSky','#8bcaff','M10 10 3 14v2l7-2v4l-2 2v1l4-1 4 1v-1l-2-2v-4l7 2v-2l-7-4V5a2 2 0 0 0-4 0Z'],
  ['weather','天气观测','香港天文台', '#c0d9ff','M6 18a4 4 0 0 1 0-8 6 6 0 0 1 12-1 4.5 4.5 0 0 1 0 9ZM4 4l1 1m4-4v1M1 9h1'],
  ['forecast','降雨临近预报','香港天文台','#58daca','M3 3h18v18H3zM9 3v18M15 3v18M3 9h18M3 15h18'],
  ['radar','降雨雷达','RainViewer', '#a4e890','M12 12l7-7M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0'],
];
const el=(tag,cls='',content='')=>{
  const node=document.createElement(tag);
  if(cls) node.className=cls;
  if(content) node.textContent=content;
  return node;
};
function replaceText(node,value) {
  const next=String(value??'');
  if(node.textContent!==next) node.textContent=next;
}
function mark(path,accent) {
  const icon=el('span','lm-symbol');
  icon.style.setProperty('--lm-color',accent);
  icon.setAttribute('aria-hidden','true');
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  const glyph=document.createElementNS(ns,'path');
  glyph.setAttribute('d',path);
  svg.append(glyph);icon.append(svg);
  return icon;
}
export function createLayers(host,{onChange,onClose,onPreset}) {
  const panel=el('div','lm');
  const heading=el('div','lm-heading');
  const close=el('button','lm-close','×');
  close.type='button';
  close.dataset.layerClose='';
  close.setAttribute('aria-label','关闭图层管理');
  close.onclick=()=>onClose();
  const summary=el('span','lm-count');
  summary.dataset.layerSummary='';
  heading.append(el('h2','','地图图层'),summary,close);
  panel.append(heading);
  panel.addEventListener('keydown',event=>{
    if(event.key==='Escape') {event.stopPropagation();onClose();}
  });

  const presets=el('div','lm-presets');
  presets.setAttribute('role','group');
  presets.setAttribute('aria-label','图层组合');
  for(const [id,name] of [['all','全部'],['traffic','交通'],['weather','气象'],['clear','清空']]) {
    const preset=el('button','',name);
    preset.type='button';
    preset.dataset.preset=id;
    preset.onclick=()=>onPreset(id);
    presets.append(preset);
  }
  const warnings=el('p','lm-warning');
  warnings.setAttribute('role','status');
  warnings.hidden=true;
  const condition=el('p','lm-condition');
  condition.hidden=true;
  panel.append(presets,condition,warnings);
  const bases=el('div','lm-bases');
  bases.setAttribute('role','radiogroup');
  bases.setAttribute('aria-label','底图');
  const radios=[];
  for(const [key,title] of [['street','街道'],['satellite','卫星']]) {
    const label=el('label','lm-base');
    const radio=el('input');
    radio.name='toc-basemap';radio.type='radio';radio.dataset.base=key;radio.value=key;
    radio.onchange=()=>{if(radio.checked) onChange('base',key);};
    radios.push(radio);
    const sample=el('span','lm-sample lm-'+key);
    sample.setAttribute('aria-hidden','true');
    label.append(radio,sample,el('span','',title));
    bases.append(label);
  }
  panel.append(el('h3','','底图 · 单选'),bases,el('h3','','叠加图层 · 可多选'));
  const switches=new Map();
  function toggle(key,name) {
    const control=el('input','lm-switch');
    control.type='checkbox';
    control.setAttribute('role','switch');
    control.dataset.layer=key;
    control.setAttribute('aria-label',name);
    control.onchange=()=>onChange(key,control.checked);
    switches.set(key,control);
    return control;
  }
  const rows=[];
  for(const [key,title,source,accent,path] of overlays) {
    const row=el('div','lm-row');
    row.dataset.layerRow=key;
    row.style.setProperty('--lm-color',accent);
    const top=el('label','lm-top');
    const count=el('span','lm-number');
    count.dataset.layerCount=key;
    const description=el('span','lm-description');
    const note=el('small','lm-note');
    note.dataset.layerNote=key;
    description.append(el('span','',title),count,note);
    top.append(mark(path,accent),description,toggle(key,title));
    const level=el('label','lm-level');
    const range=el('input');
    range.type='range';range.min='0';range.max='100';range.step='1';
    range.dataset.opacity=key;
    range.setAttribute('aria-label',title+'不透明度');
    const percent=el('span','lm-percent');
    const readout=()=>{
      const value=range.value+'%';
      replaceText(percent,value);
      range.setAttribute('aria-valuetext',value);
    };
    range.oninput=()=>{readout();onChange('opacity',range.valueAsNumber/100,key);};
    level.append(el('span','','不透明度'),range,percent);
    row.append(top,level);
    if(key==='forecast') {
      const panel=el('div','forecast-panel');
      panel.id='forecastPanel';
      row.append(panel);
    }
    rows.push({key,count,note,source,range,level,readout});
    panel.append(row);
  }
  panel.append(el('h3','','标注'));
  for(const [key,name] of [['labels','对象名称'],['streetLabels','道路名称']]) {
    const label=el('label','lm-option');
    label.append(el('span','',name),toggle(key,name));panel.append(label);
  }
  const slot=el('div','lm-google');
  slot.id='googleLayerSlot';
  panel.append(slot);
  host.replaceChildren(panel);
  return function update({layers,opacity={},base,counts={},notes={},condition:current='',warnings:alerts=[]}) {
    const active=rows.filter(r=>layers[r.key] && opacity[r.key]>0 &&
      !(r.key==='radar'&&notes.radar==='未配置'));
    replaceText(summary,'已开启 '+active.length+' / '+rows.length);
    for(const radio of radios) radio.checked=base===radio.value;
    for(const [key,input] of switches) input.checked=Boolean(layers[key]);
    for(const {key,count,note,source,range,level,readout} of rows) {
      replaceText(count,Number.isFinite(counts[key])?counts[key]:'');
      const status=String(notes[key]??'');
      replaceText(note,key==='sky'&&status.includes('演练')?status:source&&!status.includes(source)?[source,status].filter(Boolean).join(' · '):status);
      const unavailable=key==='radar'&&status==='未配置';
      switches.get(key).disabled=unavailable;
      switches.get(key).checked=layers[key]&&!unavailable;
      level.hidden=!layers[key]||unavailable;
      const value=Number.isFinite(opacity[key])?Math.max(0,Math.min(1,opacity[key])):1;
      // Polling updates never replace the thumb while keyboard or pointer input owns it.
      if(document.activeElement!==range && !range.matches(':active')) range.value=String(Math.round(value*100));
      readout();
    }
    replaceText(condition,current);
    condition.hidden=!condition.textContent;
    replaceText(warnings,[...new Set(alerts.filter(Boolean))].join(' · '));
    warnings.hidden=!warnings.textContent;
  };
}
