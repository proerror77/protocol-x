// Google encoded polylines use signed deltas in 1e-5 degrees. Reject truncated
// coordinates before plotting any part of a route on the shared map.
export function decodeTrafficLine(value) {
  if (typeof value !== 'string' || value.length > 500000) throw Error('Invalid polyline');
  let index = 0, lat = 0, lon = 0;
  function delta() {
    let result = 0;
    for (let shift = 0; shift <= 25 && index < value.length; shift += 5) {
      const n = value.charCodeAt(index++) - 63;
      if (n < 0 || n > 63) break;
      result += (n & 31) * 2 ** shift;
      if (n < 32) return result % 2 ? -(result + 1) / 2 : result / 2;
    }
    throw Error('Invalid coordinate');
  }
  const line = [];
  while (index < value.length) {
    lat += delta();
    lon += delta();
    if (Math.abs(lat) > 9000000 || Math.abs(lon) > 18000000) throw Error('Outside map');
    line.push([lat / 1e5, lon / 1e5]);
  }
  if (line.length < 2) throw Error('Missing route');
  return line;
}

const hk = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Hong_Kong', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function observation(data, now) {
  const at = Date.parse(data.observedAt), expires = Date.parse(data.expiresAt);
  const duration = n => Number.isInteger(n) && n > 0 && n <= 86400;
  if (data.provider !== 'google_routes' || data.state !== 'current' ||
      !/^[a-f0-9]{64}$/.test(data.routeKey) || !duration(data.trafficSeconds) ||
      !duration(data.staticSeconds) || !(at <= now && now < expires && expires - at === 180000) ||
      Date.parse(data.etaAt) !== at + data.trafficSeconds * 1000 ||
      data.delaySeconds !== data.trafficSeconds - data.staticSeconds ||
      typeof data.needsReview !== 'boolean' || !Number.isFinite(data.distanceMeters) || data.distanceMeters <= 0) {
    throw Error('Invalid ETA');
  }
  const delta = data.delaySeconds;
  const minutes = Math.floor(Math.abs(delta)/60), seconds = Math.abs(delta)%60;
  const elapsed = [minutes && minutes+' 分钟', seconds && seconds+' 秒'].filter(Boolean).join(' ');
  const diff = delta === 0 ? '与基准相同' : (delta > 0 ? '延后 ' : '提前 ') + elapsed;
  return {
    expires, line: decodeTrafficLine(data.encodedPolyline),
    label: '香港时间 ' + hk.format(Date.parse(data.etaAt)) + ' 到达 · ' + Math.ceil(data.trafficSeconds / 60) + ' 分钟',
    detail: '橙线 Google Maps · ' + (data.distanceMeters / 1000).toFixed(1) + ' 公里 · 同路线基准 ' +
      Math.ceil(data.staticSeconds / 60) + ' 分钟 · ' + diff + ' · Foundry ' + hk.format(at) + ' 计算 · ' +
      hk.format(expires) + ' 到期' + (data.needsReview ? ' · 请复核接驳安排' : ''),
  };
}

// Replacing the route or view invalidates the pending response too. No map
// refresh, tracking update or timer may request a paid estimate.
export function trafficEta({panel, api, context, availability, draw, reviews}) {
  const row = panel.querySelector('[data-eta=row]');
  const button = panel.querySelector('[data-route=eta]');
  const label = panel.querySelector('[data-eta=label]');
  const detail = panel.querySelector('[data-eta=detail]');
  let route, binding, proof, pending, timer;
  function clear() {
    proof=null;
    reviews?.bind(null);
    pending?.abort();
    pending = null;
    clearTimeout(timer);
    label.textContent = detail.textContent = '';
    row.classList.remove('review');
    button.disabled = false;
    button.textContent = '路况 ETA';
    draw(null);
  }
  function sync() {
    clear();
    row.hidden = !route || panel.hidden || context().role !== 'dispatcher';
    const reason = row.hidden ? '' : availability();
    button.hidden = row.hidden || Boolean(reason);
    detail.textContent = row.hidden ? '' : reason || '手动查询 Google Maps 路况路线 · 按次计费';
  }
  function setRoute(points,link) {
    route = points;
    binding = points && !points.via && link?.kind==='task' ? link : null;
    sync();
  }
  button.onclick = async () => {
    const {eventId, role} = context();
    if (!route || panel.hidden || pending || !eventId || role !== 'dispatcher' || availability()) return;
    clear();
    const request = pending = new AbortController();
    button.disabled = true;
    detail.textContent = '正在核对 Google Maps 路况与 Foundry 估时…';
    try {
      const data = await api('/api/events/' + encodeURIComponent(eventId) + '/traffic-eta', {
        method: 'POST', cache: 'no-store', signal: AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
        body: JSON.stringify(route),
      });
      if (request !== pending) return;
      if (panel.hidden || context().eventId !== eventId || context().role !== 'dispatcher' || availability()) {
        sync();
        return;
      }
      const result = observation(data, Date.now());
      if(binding && typeof data.etaEvidence==='string' && data.etaEvidence)
        proof={token:data.etaEvidence,expires:result.expires};
      label.textContent = result.label;
      detail.textContent = result.detail;
      if (data.needsReview && data.reviewStatus === 'unconfirmed') {
        detail.textContent += ' · 复核事项写入未确认，请刷新复核列表核对。';
      } else if (data.needsReview && data.reviewStatus === 'pending' && data.reviewId) {
        reviews?.bind(data.reviewId);
      }
      row.classList.toggle('review', data.needsReview);
      button.textContent = '更新路况';
      draw(result.line);
      timer = setTimeout(() => {
        clear();
        detail.textContent = '路况估时已过期，请重新查询。';
      }, result.expires - Date.now());
    } catch (error) {
      if (request !== pending) return;
      clear();
      if (error.name === 'TimeoutError' || error.status === 504) {
        detail.textContent = '查询超时，可能已计费。请先查看路况复核列表，避免重复查询。';
        return;
      }
      detail.textContent = error.status === 429 ? '已达查询限额，请稍后再试。' : '未核实动态 ETA，仍可查看 OSRM 静态路线。';
    } finally {
      if (request === pending) {
        pending = null;
        button.disabled = false;
      }
    }
  };
  function evidence(link) {
    return binding && link===binding && link.kind==='task' && context().eventId===link.event &&
      context().role==='dispatcher' && !availability() && !panel.hidden && proof?.expires>Date.now() ? proof : null;
  }
  return {setRoute, sync, evidence};
}
