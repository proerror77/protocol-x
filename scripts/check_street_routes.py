"""Read-only browser check against the isolated HK route and street installation."""
from playwright.sync_api import expect, sync_playwright

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel='chrome')
    page = browser.new_page(viewport={'width':1440, 'height':940})
    errors = []
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto('http://127.0.0.1:8457/',wait_until='domcontentloaded')
    page.locator('[data-tab=routes]').click()
    panel = page.locator('#content')
    expect(panel).to_contain_text('北大嶼山公路',timeout=12000)
    expect(page.locator('.terrain-globe canvas').first).to_be_visible(timeout=15000)
    page.locator('#dim').click()
    page.locator('.leaflet-tile-loaded[src*="World_Street_Map"]').first.wait_for()
    page.get_by_text('添加途经点').click()
    # Tsuen Wan road north of the initial HK route in the full-line viewport.
    with page.expect_response('**/api/route') as response:
        page.mouse.click(842,244)
    assert response.value.ok and response.value.request.post_data_json['via']
    expect(panel).to_contain_text('不再经过')
    expect(panel).to_contain_text('新增道路')
    pin = page.locator('.via-pin')
    expect(pin).to_be_visible()
    box = pin.bounding_box()
    page.mouse.move(box['x']+14,box['y']+14)
    page.mouse.down()
    with page.expect_response('**/api/route') as moved:
        page.mouse.move(box['x']+26,box['y']+22,steps=8)
        page.mouse.up()
    assert moved.value.request.post_data_json['via'] != response.value.request.post_data_json['via']
    expect(panel).to_contain_text('恢复原路线')
    page.locator('#street').click()
    expect(page.locator('#street')).to_have_text('卫星')
    page.locator('#dim').click()
    expect(page.locator('.terrain-globe canvas').first).to_be_visible()
    page.locator('#street').click()
    expect(panel).to_contain_text('新路线')
    page.get_by_text('恢复原路线').click()
    expect(panel).not_to_contain_text('新路线')
    expect(pin).to_have_count(0)
    assert not errors,errors
    browser.close()
    print('Street, waypoint edit, 3D comparison and revert passed')
