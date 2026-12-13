"""Read-only browser check for the local HKO overlay. Nonzero rain below is synthetic."""
from datetime import datetime, timezone, timedelta
from io import BytesIO
from time import monotonic, time
from PIL import Image
from playwright.sync_api import sync_playwright,expect

BASE = 'http://127.0.0.1:8458'
HK = timezone(timedelta(hours=8))


def track_color(page, selector, expected, threshold=.12):
    """Read rendered pixels, not just the presence of an imagery provider or HTML node."""
    stop = monotonic()+20
    while True:
        image = Image.open(BytesIO(page.locator(selector).screenshot(timeout=25000))).convert('RGB')
        pixels = image.resize((120,80), Image.Resampling.NEAREST)
        colors = pixels.get_flattened_data() if hasattr(pixels,"get_flattened_data") else pixels.getdata()
        ratio = sum(1 for pixel in colors
                    if all(abs(a-b)<=20 for a,b in zip(pixel,expected)))/9600
        if (ratio>=threshold if threshold else ratio<.01):
            return round(ratio,3)
        assert monotonic()<stop,(selector, expected, threshold, ratio)
        page.wait_for_timeout(350)


def synthetic():
    issued = int(time())-5
    # A regular grid encompassing both endpoints and the route. Fixed values permit
    # exact assertions for dry, missing, light and heavy half-hour amounts.
    ys = [22.64-.018*i for i in range(33)]
    xs = [113.76+.018*i for i in range(44)]
    return dict(status='ok',issued=issued,expires=issued+1800,retry_in=90,latitudes=ys,longitudes=xs,
        frames=[dict(end=issued+1800*(i+1),values=[value]*(len(ys)*len(xs)))
                for i,value in enumerate([0,None,2.5,25])])


with sync_playwright() as runtime:
    # Capture authentic read-only responses before launch; avoid making this a live
    # Foundry/OSRM latency benchmark while WebGL is rendering.
    api=runtime.request.new_context(base_url=BASE, timeout=45000)
    situation=api.get('/api/situation')
    assert situation.ok, situation.status
    snapshot=situation.json()
    task=snapshot['tasks'][0]
    def site(key):
        row=next(item for item in snapshot['sites'] if item['id']==key)
        return {k: row[k] for k in ('latitude','longitude')}
    planned=api.post('/api/route',data={'origin':site(task['originSiteId']),'destination':site(task['destinationSiteId']),
        'revision':task['revision']})
    assert planned.ok,planned.status
    grid=(snapshot.get('layers') or {}).get('nowcast') or api.get('/api/nowcast').json()
    print('Pinned local task revision',task['revision'],'OSRM metres',planned.json()['routes'][0]['meters'],flush=True)
    browser=runtime.chromium.launch(channel='chrome',timeout=65000)
    page=browser.new_page(viewport={'width':1440,'height':940})
    page.set_default_timeout(40000)
    page.route('**/api/situation', lambda r:r.fulfill(json=snapshot))
    page.route('**/api/route', lambda r:r.fulfill(json=planned.json()))
    page.route('**/api/tak', lambda r:r.fulfill(json={'state':'disabled','entities':[]}))
    page.route('**/api/nowcast', lambda r:r.fulfill(json=grid))
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.add_init_script("""localStorage.setItem('toc-overlay-v1',JSON.stringify({
      layers:{forecast:true,route:true,radar:false,weather:false,sky:false,tak:false,sites:false},
      opacity:{forecast:1}}))""")
    page.goto(BASE+'/',wait_until='domcontentloaded')
    page.locator('[data-tab=routes]').click(timeout=30000)
    page.locator('#layerBadge').click(timeout=30000)
    control=page.locator('#forecastPanel')
    frame=lambda n:control.locator(f'[data-frame="{n}"]')
    indicator=page.locator('#routeRain')

    if grid.get('status') in ('ok','cached') and grid['expires']>time():
        expect(frame(0)).to_be_enabled(timeout=30000)
        for i,item in enumerate(grid['frames']):
            expect(frame(i)).to_have_text(datetime.fromtimestamp(item['end'],HK).strftime('%H:%M'))
        expect(indicator).to_be_visible(timeout=25000)
        print('HKO local feed',grid['status'],grid['issued'],indicator.inner_text(),flush=True)
    else:
        print('HKO feed not available for live assertion',grid.get('status'),flush=True)
    # Synthetic replay is browser-only and never touches the service cache or Foundry.
    sample=synthetic()
    if snapshot.get('layers'):
        snapshot['layers']['nowcast']=sample
        page.locator('#sync').click()
    page.unroute('**/api/nowcast')
    page.route('**/api/nowcast',lambda route:route.fulfill(json=sample))
    switch=page.locator('input[data-layer=forecast]')
    switch.uncheck()
    switch.check()
    expect(control.locator('p')).to_contain_text('沿线最高 0 mm · 覆盖 100%',timeout=20000)
    expect(indicator).to_contain_text('沿线最高 0 mm')
    page.locator('#globe:not(.warming) .terrain-globe canvas').first.wait_for(timeout=44000)
    expect(page.locator('#globe')).to_be_visible()
    frame(1).click()
    expect(indicator).to_contain_text('沿线暂无覆盖')
    expect(control.locator('p')).to_contain_text('沿线无有效网格')
    expect(control.get_by_text('查看沿线峰值位置')).to_be_hidden()
    for i in (2,3,2,3):
        frame(i).click()
    expect(frame(3)).to_have_attribute('aria-pressed','true')
    expect(indicator).to_contain_text('沿线最高 25 mm · 覆盖 100%')
    print('Synthetic 3D heavy frame pixel share',track_color(page,'#globe',(202,72,171)),flush=True)
    expect(control.get_by_text('查看沿线峰值位置')).to_be_visible()
    frame(2).click()
    expect(indicator).to_contain_text('沿线最高 2.5 mm')
    print('Synthetic 3D light frame pixel share',track_color(page,'#globe',(0,198,178)),flush=True)
    page.locator('#dim').click()
    expect(page.locator('#globe')).to_be_hidden()
    expect(page.locator('#flat img.forecast-grid')).to_have_count(1)
    print('Synthetic 2D light frame pixel share',track_color(page,'#flat',(0,198,178)),flush=True)
    frame(3).click()
    print('Synthetic 2D heavy frame pixel share',track_color(page,'#flat',(202,72,171)),flush=True)
    page.locator('input[data-layer=route]').uncheck()
    expect(indicator).to_be_hidden()
    expect(control.locator('p')).to_contain_text('载入路线')
    page.locator('input[data-layer=route]').check()
    expect(indicator).to_contain_text('覆盖 100%')
    frame(0).click()
    track_color(page,'#flat',(202,72,171),0)
    frame(3).click()
    # Expire only this page's clock. The regression must clear the current
    # forecast when the publication expires even while the selected frame is future.
    page.evaluate('(expires)=>{Date.now=()=>expires*1000}',sample['expires'])
    expect(control.locator('p')).to_have_text('时段不可用',timeout=8000)
    for i in range(4):
        expect(frame(i)).to_be_disabled()
    expect(page.locator('#flat img.forecast-grid')).to_have_count(0)
    expect(indicator).to_be_hidden()
    assert not errors,errors
    print('Four periods, route coverage, null/dry distinction, switches, expiry passed')
    browser.close()
    api.dispose()
