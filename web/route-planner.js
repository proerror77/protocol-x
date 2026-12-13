// Event-scoped route state shared by both renderers. All internal positions are [lat, lon].
export function routePlanner({ panel, api, context, change, fit }) {
  const button = name => panel.querySelector('[data-route=' + name + ']');
  const summary = panel.querySelector('output');
  const choices = panel.querySelector('select');
  const other = panel.querySelector('small');
  let origin, destination, task, active, tracking, result, expires, picking;
  let selected = 0;

  function clearResult(message) {
    active?.abort();
    active = result = null;
    button('impact').hidden = true;
    choices.hidden = true;
    choices.replaceChildren();
    summary.textContent = message;
    other.textContent = '';
  }
  function reset() {
    clearResult('');
    origin = destination = tracking = picking = task = null;
    button('follow').disabled = true;
    panel.hidden = true;
    change();
  }
  function start(point) {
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
  function display() {
    const route = result.routes[selected];
    button('impact').hidden = !(context().bootstrap?.route_impacts && route.digest);
    button('impact').disabled = false;
    summary.textContent = `${(route.meters/1000).toFixed(1)} 公里 · 约 ${Math.ceil(route.seconds/60)} 分钟`;
    other.textContent = (tracking ? '跟随任务 · ' : '') + new Date(result.planned_at).toLocaleTimeString('zh-CN') +
      ' · OSRM / © OpenStreetMap contributors · 未计实时拥堵';
    change();
  }
  async function plan(autoFit = false) {
    if (!destination || !origin) return;
    clearResult('正在计算道路路线…');
    picking = false;
    button('retry').disabled = false;
    const request = new AbortController();
    active = request;
    change();
    try {
      const data = await api('/api/events/' + encodeURIComponent(context().eventId) + '/routes', {
        method: 'POST', signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
        body: JSON.stringify({ origin: pointObject(origin), destination: pointObject(destination) }),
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
  button('pick').onclick = () => start(null);
  button('retry').onclick = () => plan(true);
  button('close').onclick = reset;
  choices.onchange = () => { selected = choices.selectedIndex; display(); };
  return {
    reset, pick, observe, start: () => start(null),
    get geometry() {
      return { origin, destination, line: result?.routes[selected].coordinates.map(([lon,lat]) => [lat,lon]) };
    },
  };
}
