// No names, IDs, task labels or observation records go into Google URLs.
export function googleMapsUrl(routePoints,key=null) {
  const {origin,destination,via}=routePoints||{};
  const coordinate=point=>{
    if(!Array.isArray(point)||point.length!==2||!point.every(Number.isFinite)||
      Math.abs(point[0])>90||Math.abs(point[1])>180) throw Error('无效地图坐标');
    return point.join(',');
  };
  const route=origin&&destination;
  const url=new URL('https://www.google.com/maps/'+(key?'embed/v1/'+(route?'directions':'view'):route?'dir/':'@'));
  const params=url.searchParams;
  if(key) params.set('key',key);
  else params.set('api','1');
  if(route) {
    params.set('origin',coordinate(origin));
    params.set('destination',coordinate(destination));
    if(via) params.set('waypoints',coordinate(via));
    params.set(key?'mode':'travelmode','driving');
  } else {
    if(!key) params.set('map_action','map');
    params.set('center','22.35,114.08');
    params.set('zoom','11');
  }
  return url.href;
}

export function googleControls(route,key) {
  const box=document.createElement('div');
  box.className='google-maps';
  const link=document.createElement('a');
  link.href=googleMapsUrl(route);
  link.rel='noopener noreferrer';
  link.target='_blank';
  link.textContent=route?'Google Maps 打开路线 ↗':'Google Maps 查看香港 ↗';
  box.append(link);
  if(key) {
    const embed=document.createElement('button');
    embed.textContent='打开 Google 底图';
    embed.onclick=()=>{
      const dialog=document.createElement('dialog');
      dialog.className='google-view';
      const close=document.createElement('button');
      close.textContent='返回 TOC ×';
      close.onclick=()=>dialog.close();
      const frame=document.createElement('iframe');
      frame.title='Google Maps 参考底图';
      frame.referrerPolicy='strict-origin-when-cross-origin';
      frame.src=googleMapsUrl(route,key);
      dialog.append(close,frame);
      dialog.onclose=()=>dialog.remove();
      document.body.append(dialog);
      dialog.showModal();
      close.focus();
    };
    box.append(embed);
  }
  const hint=document.createElement('small');
  hint.textContent=route?'打开后仅共享起终点和途经点，Google 会自行算路。':
    key?'参考视图不包含任务或人员。':'未配置内嵌底图密钥，可在新窗口查看。';
  box.append(hint);
  return box;
}

export function linkedPerson(item,members) {
  if(!item?.personId||item.category!=='position'||!item.cotUid) return null;
  const member=members.find(m=>m.personId===item.personId&&m.suspended===false);
  return member?.personId||null;
}

export function markerCaption(item) {
  const synthetic=item.synthetic===true||item.sourceSystem==='synthetic';
  const name=item.callsign||item.uid||'未知';
  if(item.layer==='weather') {
    const values=[];
    if(Number.isFinite(item.temperature)) values.push(item.temperature+'°C');
    if(Number.isFinite(item.rain)) values.push(item.rain+' mm');
    return {name,detail:values.join(' · ')||'暂无读数'};
  }
  if(item.layer==='sky') {
    const height=item.ground?'地面':Number.isFinite(item.geometric_altitude)?
      Math.round(item.geometric_altitude)+' m':Number.isFinite(item.altitude)?
        '气压 '+Math.round(item.altitude)+' m':'高度未知';
    const heading=Number.isFinite(item.heading)?' · '+Math.round(item.heading)%360+'°':'';
    return {name:synthetic&&!name.includes('演练')?'演练 '+name:name,detail:height+heading};
  }
  return {name,detail:synthetic?'演练':'CoT'};
}

export function markerButton(item,select,labels=true) {
  const node=document.createElement('button');
  const plane=item.layer==='sky', weather=item.layer==='weather';
  const caption=markerCaption(item);
  node.className=plane?'sky-pin':weather?'weather-pin':'operator-pin';
  node.type='button';
  node.dataset.labels=String(labels);
  node.dataset.layer=plane?'sky':weather?'weather':'tak';
  node.setAttribute('aria-pressed',String(Boolean(item.chosen)));
  if(plane || weather) {
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d',plane?'M12 1Q14 1 14 6V9L22 14V16L14 14V19L17 21V23L12 22L7 23V21L10 19V14L2 16V14L10 9V6Q10 1 12 1Z':
      'M12 2C10 6 5 10 5 15a7 7 0 0 0 14 0c0-5-5-9-7-13Z');
    icon.append(path);
    node.append(icon);
    node.dataset.uid=item.uid||item.callsign;
    if(weather) {
      node.dataset.reading=item.rain>0?item.rain+' mm':Number.isFinite(item.temperature)?item.temperature+'°':'';
      node.dataset.raining=String(item.rain>0);
    }
    node.dataset.synthetic=String(item.synthetic===true||item.sourceSystem==='synthetic');
    if(item.color) node.style.setProperty('--pin-color',item.color);
    if(plane) {
      if(Number.isFinite(item.heading)) node.style.setProperty('--heading',item.heading+'deg');
      node.classList.toggle('on-ground',!!item.ground);
    }
  } else node.dataset.operator=item.personId;
  const name=document.createElement('b');
  const source=document.createElement('small');
  name.textContent=caption.name;
  source.textContent=caption.detail;
  node.append(name,source);
  node.title=(plane?'航空观测 ':weather?'气象站 ':'联系 ')+caption.name+' · '+caption.detail;
  node.setAttribute('aria-label',node.title);
  node.onclick=e=>{e.stopPropagation();select(item);};
  return node;
}
