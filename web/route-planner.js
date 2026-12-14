// Event-scoped route state shared by both renderers. All internal positions are [lat, lon].
export function routePlanner({ panel, api, context, change, fit, eta }) {
  const button = name => panel.querySelector('[data-route=' + name + ']');
  const summary = panel.querySelector('output');
  const choices = panel.querySelector('select');
  const other = panel.querySelector('small');
  let origin, destination, task, active, tracking, result, expires, picking;
  let selected = 0, via, previous, link;
  const lineOf = route => route?.coordinates.map(([lon,lat])=>[lat,lon]);
  function resetVia() {
    previous=via=null;
    button('undo').hidden=true;
    button('via').disabled=button('reverse').disabled=true;
    button('via').textContent='加途经点';
  }

  function clearResult(message) {
    eta?.setRoute(null);
    active?.abort();
    active = result = null;
    button('impact').hidden = true;
    choices.hidden = true;
    choices.replaceChildren();
    summary.textContent = message;
    other.textContent = '';
  }
  function reset() {
    link=null;
    resetVia();
    clearResult('');
    origin = destination = tracking = picking = task = null;
    button('follow').disabled = true;
    panel.hidden = true;
    change();
  }
  function start(point, source=null) {
    link=source;
    resetVia();
    clearResult(point ? '点击地图选择终点' : '依次点击地图选择起点和终点');
    origin = point;
    destination = null;
    tracking = null;
    picking = true;
    button('retry').disabled = true;
    panel.hidden = false;
    change();
  }
  function pointObject([latitude, longitude]) { return { latitude, longitude }; }
  function points() {
    return {origin:pointObject(origin), destination:pointObject(destination), ...(via?{via:pointObject(via)}:{})};
  }
  function display() {
    eta?.setRoute(points(),link);
    const route = result.routes[selected];
    button('impact').hidden = !(context().bootstrap?.route_impacts && route.digest);
    button('impact').disabled = false;
    summary.textContent = `蓝线 OSRM · ${(route.meters/1000).toFixed(1)} 公里 · 约 ${Math.ceil(route.seconds/60)} 分钟`;
    other.textContent = (tracking ? '跟随任务 · ' : '') + new Date(result.planned_at).toLocaleTimeString('zh-CN') +
      ' · OSRM / © OpenStreetMap contributors · 未计实时拥堵';
    button('via').disabled=button('reverse').disabled=false;
    button('via').textContent=via?'移动途经点':'加途经点';
    if(via && previous) {
      const delta=(route.meters-previous.meters)/1000;
      const mins=Math.round((route.seconds-previous.seconds)/60);
      summary.textContent+=' · 比原路线 '+(delta>=0?'+':'')+delta.toFixed(1)+' km / '+(mins>=0?'+':'')+mins+' 分钟';
      other.textContent='虚线为原路线 · '+other.textContent;
    }
    if(route.streets?.length) other.textContent+=' · 经 '+route.streets.slice(0,4).map(name=>name.replace(/^([\u3400-\u9fff]+) [A-Za-z].*$/,'$1')).join('、');
    change();
  }
  async function plan(autoFit = false) {
    if (!destination || !origin) return;
    clearResult('正在计算道路路线…');
    picking = false;
    button('via').disabled=button('reverse').disabled=true;
    button('retry').disabled = false;
    const request = new AbortController();
    active = request;
    change();
    try {
      const data = await api('/api/events/' + encodeURIComponent(context().eventId) + '/routes', {
        method: 'POST', signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
        body: JSON.stringify({ ...points(), directions:Boolean(via||!context().bootstrap?.route_impacts) }),
      });
      if (request.signal.aborted) return;
      active = null;
      result = data;
      expires = Date.now() + data.ttl_seconds * 1000;
      selected = 0;
      data.routes.forEach((route, i) => choices.add(new Option(
        (i ? '备选 ' + i : '推荐') + ' · ' + Math.ceil(route.seconds/60) + ' 分钟', i)));
      choices.hidden = data.routes.length < 2;
      display();
      if (autoFit) fit(data.routes[0].coordinates.map(([lon, lat]) => [lat, lon]));
    } catch (error) {
      if (request.signal.aborted) return;
      clearResult(error.name === 'TimeoutError' ? '算路超时，请重试' : error.message);
      change();
    }
  }
  function pick(point) {
    if (!picking) return false;
    if(picking==='via') {
      via=point;
      button('undo').hidden=false;
      plan(true);
      return true;
    }
    if (!origin) {
      origin = point;
      summary.textContent = '已选起点 A · 点击地图选择终点 B';
      change();
    } else {
      destination = point;
      plan();
    }
    return true;
  }
  function observe(point) {
    task = point;
    button('follow').disabled = !point;
    if (tracking && point?.uid !== tracking) {
      start(null);
      summary.textContent = '任务定位已失效或切换，请重选起点';
      return;
    }
    if (tracking && (origin[0] !== point.latitude || origin[1] !== point.longitude)) {
      origin = [point.latitude, point.longitude];
      previous=null;
      if (destination) plan();
      else change();
    } else if (result && Date.now() >= expires) {
      plan();
    }
  }
  button('impact').onclick = async () => {
    const route = result?.routes[selected];
    if (!route?.digest || !context().bootstrap?.route_impacts || Date.now() >= expires) return;
    button('impact').disabled = true;
    other.textContent = '正在核对路网并建立独立的 MDN 演练任务…';
    try {
      const drill = await api('/api/drills/storm', {
        method: 'POST',
        body: JSON.stringify({
          origin: pointObject(origin), destination: pointObject(destination), route_digest: route.digest,
        }),
      });
      if (route === result?.routes[selected]) location.assign('/static/storm.html?run=' + encodeURIComponent(drill.run));
    } catch (error) {
      if (route !== result?.routes[selected]) return;
      other.textContent = error.message;
      button('impact').disabled = false;
    }
  };
  button('follow').onclick = () => {
    if (!task) return;
    start([task.latitude, task.longitude]);
    tracking = task.uid;
  };
  button('example').onclick = () => {
    start([22.3155, 113.9362]);
    destination = [22.2953, 114.1721];
    plan(true);
  };
  button('via').onclick=()=>{
    if(!result)return;
    previous??=result.routes[selected];
    picking='via';
    if(link) link={...link,kind:'edited'};
    eta?.setRoute(null);
    button('undo').hidden=false;
    summary.textContent='点击地图设置途经点，原路线将保留为虚线';
  };
  button('undo').onclick=()=>{resetVia();plan(true);};
  button('reverse').onclick=()=>{
    if(!origin||!destination)return;
    tracking=null;
    if(link)link={...link,kind:'edited'};
    [origin,destination]=[destination,origin];
    resetVia();
    plan(true);
  };
  button('pick').onclick = () => start(null,link?.kind==='pick'?link:null);
  button('retry').onclick = () => plan(true);
  button('close').onclick = reset;
  choices.onchange = () => { selected = choices.selectedIndex; display(); };
  return {
    reset, pick, observe, start: () => start(null),
    get transfer() {return link;},
    evidence(row) {
      if(!link || link.kind!=='task' || link.event!==row.eventId || link.id!==row.transferId ||
         link.opsVersion!==row.opsVersion || link.revision!==row.revision || !result || Date.now()>=expires ||
         panel.hidden || active || picking || via || tracking || !origin || !destination ||
         origin[0]!==row.origin?.latitude || origin[1]!==row.origin?.longitude ||
         destination[0]!==row.destination?.latitude || destination[1]!==row.destination?.longitude)return null;
      return eta?.evidence?.(link) ?? null;
    },
    pickForTransfer(binding) {start(null,binding);},
    useTransfer(binding,a,b) {
      start([a.latitude,a.longitude],binding);
      destination=[b.latitude,b.longitude];
      return plan(true);
    },
    bindingPoints(binding) {
      if(!binding || link!==binding || link.kind!=='pick' || !result || Date.now()>=expires ||
         tracking || via || picking || active || panel.hidden || !origin || !destination ||
         origin.every((x,i)=>x===destination[i]))return null;
      return points();
    },
    alternatives() {
      if (!result || Date.now() >= expires) return [];
      return result.routes.filter((_, i) => i !== selected)
        .map(({meters, seconds}) => ({meters, seconds}));
    },
    get geometry() {
      return { origin, destination, via, previous:via?lineOf(previous):null, line:lineOf(result?.routes[selected]) };
    },
  };
}
