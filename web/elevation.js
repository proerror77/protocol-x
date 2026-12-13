// XYZ heights use Terrarium RGB. The HK grid has a separate vertical datum.
const world = 40075016.68557849;
const globalBase = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';
const size = 256;

export function xyz(lat, lon, zoom) {
  const sin = Math.sin(Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI / 180);
  const n = 2 ** zoom;
  return [((lon + 180) / 360 * n + n) % n,
    Math.max(0, Math.min(n - 1e-8, (0.5 - Math.atanh(sin) / (2 * Math.PI)) * n))];
}

export function decode(bytes) {
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) {
    grid[i] = bytes[4*i] * 256 + bytes[4*i+1] + bytes[4*i+2] / 256 - 32768;
  }
  return grid;
}

async function raster(url, signal) {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
  if (!response.ok) throw new Error('DEM ' + response.status);
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
  try {
    if (image.width !== size || image.height !== size) throw new Error('Invalid DEM dimensions');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return decode(ctx.getImageData(0, 0, size, size).data);
  } finally {
    image.close();
  }
}

export function elevationSource(config, signal, warn) {
  const hk = new Set(config.tiles);
  const cache = new Map();
  function load(key, local) {
    const url = (local ? '/terrain/hk/' : globalBase) + key + '.png';
    if (!cache.has(url)) {
      const pending = raster(url, signal).catch(error => {
        if (cache.get(url) === pending) cache.delete(url);
        throw error;
      });
      cache.set(url, pending);
      if (cache.size > 128) cache.delete(cache.keys().next().value);
    }
    return cache.get(url);
  }

  async function tile(z, x, y) {
    const key = [z,x,y].join('/');
    let local;
    if (hk.has(key)) {
      try { local = await load(key, true); }
      catch { warn('香港高程读取失败，尝试全球数据'); }
    }
    // Global tiles are available to z15. Do not report the HK survey's
    // zero-filled margins as measured sea level.
    return { local, global: () => load(key, false) };
  }

  async function mesh(x, y, level) {
    const z = Math.min(15, Math.max(0, level - 2));
    const scale = 2 ** (level - z);
    const grid = await tile(z, Math.floor(x/scale), Math.floor(y/scale));
    const result = new Float32Array(65*65);
    let base;
    if (!grid.local || grid.local.includes(0)) {
      try { base = await grid.global(); }
      catch { warn('部分地形缺失 · 空白区不提供高程'); }
    }
    for (let j = 0; j <= 64; j++) {
      const row = Math.min(255, Math.floor((y % scale + j/64) * size/scale));
      for (let i = 0; i <= 64; i++) {
        const col = Math.min(255, Math.floor((x % scale + i/64) * size/scale));
        const k = row*size + col;
        result[j*65+i] = grid.local?.[k] || base?.[k] || 0;
      }
    }
    return result;
  }

  async function sample(lat, lon, zoom = 15) {
    if (Math.abs(lat) > 85.05112878) throw new Error('Outside DEM');
    const [x,y] = xyz(lat, lon, zoom);
    const tx = Math.floor(x), ty = Math.floor(y);
    const grid = await tile(zoom, tx, ty);
    const col = Math.floor((x % 1)*size), row = Math.floor((y % 1)*size);
    const k = row*size + col;
    const local = Boolean(grid.local?.[k]);
    const values = local ? grid.local : await grid.global();
    const m = world * Math.cos(lat*Math.PI/180) / (size * 2 ** zoom);
    // Cross tile boundaries without mixing vertical datums in a derivative.
    async function neighbor(dx, dy) {
      const u = col + dx, v = row + dy;
      let pixels = values;
      if (u < 0 || u >= size || v < 0 || v >= size) {
        const n = 2 ** zoom;
        const adjacent = await tile(zoom, (tx + Math.floor(u/size) + n) % n, ty + Math.floor(v/size));
        pixels = local ? adjacent.local : await adjacent.global();
      }
      const h = pixels?.[((v + size) % size)*size + (u + size) % size];
      return local && h === 0 ? undefined : h;
    }
    const sides = await Promise.all([neighbor(1,0),neighbor(-1,0),neighbor(0,1),neighbor(0,-1)])
      .catch(() => []);
    const slope = sides.length === 4 && sides.every(Number.isFinite)
      ? 100 * Math.hypot(sides[0]-sides[1], sides[2]-sides[3]) / (2*m) : null;
    return { height: values[k], slope, local, spacing: m };
  }
  return { mesh, sample };
}
