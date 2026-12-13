"""Exercise simultaneous overlays without sending external orders or changing devices."""
from playwright.sync_api import sync_playwright,expect

with sync_playwright() as p:
    b=p.chromium.launch(channel='chrome')
    d=b.new_page(viewport={'width':1440,'height':940})
    errors=[]
    d.on('pageerror',lambda e: errors.append(str(e)))
    d.goto('http://127.0.0.1:8458/',wait_until='domcontentloaded')
    if d.request.get('http://127.0.0.1:8458/api/map-config').json().get('governed'):
        d.locator('#layerBadge').click(timeout=30000)
        d.locator('details[data-governance] > summary').click()
        expect(d.locator('details[data-frame]')).to_have_count(4,timeout=20000)
        d.locator('[data-layer-close]').click()
    d.locator('#scenarioTab').click(timeout=20000)
    d.locator('#decisionMessage').fill('15 分钟后出发')
    d.locator('[data-tab=layers]').click()
    expect(d.locator('#layerDock')).to_be_visible()
    d.locator('#globe:not(.warming) .terrain-globe canvas').first.wait_for(timeout=42000)
    for cls in ['.operator-pin','.weather-pin','.sky-pin']:
        d.locator('#globe '+cls+':visible').first.wait_for(timeout=17000)
    print('3D layers',d.locator('#layerBadge').inner_text(),flush=True)
    d.screenshot(path='/tmp/toc-layers.png')
    slider=d.locator('[data-opacity=weather]')
    slider.press('Home')
    expect(d.locator('#globe .weather-pin')).to_have_count(0)
    slider.press('End')
    expect(d.locator('#globe .weather-pin:visible').first).to_be_visible()
    d.locator('[data-preset=traffic]').click()
    expect(d.locator('#globe .weather-pin')).to_have_count(0)
    expect(d.locator('#globe .sky-pin:visible').first).to_be_visible()
    d.locator('[data-preset=all]').click()
    d.locator('[data-base=satellite]').check()
    expect(d.locator('#street')).to_have_text('卫星')
    d.locator('#dim').click()
    for cls in ['.operator-pin','.weather-pin','.sky-pin']:
        expect(d.locator('#flat '+cls).first).to_be_attached(timeout=15000)
    d.locator('input[data-layer=weather]').uncheck()
    expect(d.locator('#flat .weather-pin')).to_have_count(0)
    expect(d.locator('#decisionMessage')).to_have_value('15 分钟后出发')
    d.reload(wait_until='domcontentloaded')
    d.locator('#layerBadge').click(timeout=20000)
    expect(d.locator('[data-base=satellite]')).to_be_checked()
    expect(d.locator('input[data-layer=weather]')).not_to_be_checked()
    d.locator('[data-preset=all]').click()
    d.locator('[data-layer-close]').click()
    d.locator('#events button').first.click()
    for cls in ['.operator-pin','.weather-pin','.sky-pin']:
        expect(d.locator(cls)).to_have_count(0)
    assert not errors,errors
    print('Opacity, presets, 2D continuity, retained draft, saved preference and historical isolation passed')
    b.close()
