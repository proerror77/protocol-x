"""Run on the local hk-exercise installation with Cesium, HK DTM and OSRM."""
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome")
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.text.startswith("Cesium render") else None)
    page.on("request", lambda req: errors.append(req.url) if req.method == 'POST'
            and not req.url.endswith('/api/route') else None)
    page.goto("http://127.0.0.1:8456/", wait_until="domcontentloaded")
    content = page.locator("#content")
    expect(content).to_contain_text("km", timeout=12000)
    expect(page.locator(".terrain-globe canvas").first).to_be_visible(timeout=15000)
    assert page.locator("#globe").bounding_box()["width"] <= page.locator("#drawer").bounding_box()["x"]
    page.locator('[data-tool="road"]').click()
    expect(page.locator(".terrain-info")).to_contain_text("65 点采样", timeout=30000)
    print(page.locator(".terrain-info").inner_text(), flush=True)
    page.locator('[data-tool="peak"]').click()
    expect(page.locator(".terrain-info")).to_contain_text("HKPD", timeout=15000)
    print(page.locator(".terrain-info").inner_text(), flush=True)
    page.locator('[data-tool="contours"]').click()
    expect(page.locator('[data-tool="contours"]')).to_have_attribute("aria-pressed", "true")
    page.locator("#events button").filter(has_text="设备收到").click()
    expect(content).to_contain_text("只读")
    expect(page.locator('[data-tool="road"]')).to_be_hidden()
    page.locator("#now").click()
    expect(page.locator('[data-tool="road"]')).to_be_visible()
    page.locator('[data-tab="review"]').click()
    expect(content).to_contain_text("合成观测")
    page.locator('[data-tab="tak"]').click()
    print(content.inner_text(), flush=True)
    expect(content).to_contain_text("Protocol X")
    page.locator('#dim').click()
    expect(page.locator("#globe")).to_be_hidden()
    page.locator('[data-tab="routes"]').click()
    page.get_by_text("地图选点").click()
    for name in ("香港国际机场", "尖沙咀酒店"):
        box = page.locator(".leaflet-tooltip").filter(has_text=name).bounding_box()
        page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] + 6)
        if name == "香港国际机场":
            expect(content).to_contain_text("选择终点 B")
    expect(content).to_contain_text("km", timeout=8000)
    # Synthetic connector response exercises the web client without sending CoT.
    now = datetime.now(timezone.utc)
    feed = {"state": "configured", "entities": [{
        "uid": "test-pli", "callsign": "TEST-PLI", "latitude": 22.32, "longitude": 114.02,
        "time": (now - timedelta(seconds=1)).isoformat(), "stale": (now + timedelta(seconds=4)).isoformat(),
    }]}
    page.route("**/api/tak", lambda route: route.fulfill(json=feed))
    page.locator("#sync").click()
    marker = page.locator(".leaflet-tooltip").filter(has_text="TEST-PLI")
    expect(marker).to_have_count(1)
    expect(marker).to_have_count(0, timeout=8000)
    page.route("**/api/situation", lambda route: route.fulfill(status=503))
    page.locator("#sync").click()
    expect(page.locator("#health")).to_contain_text("已断开")
    expect(page.locator("#events button")).to_have_count(0)
    expect(page.locator(".leaflet-tooltip")).to_have_count(0)
    page.unroute("**/api/situation")
    page.route("**/terrain/config", lambda route: route.abort())
    page.set_viewport_size({"width": 390, "height": 844})
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#notice")).to_contain_text("已返回二维")
    expect(page.locator("#drawer")).to_be_hidden()
    page.locator('[data-tab="task"]').click()
    expect(content).to_contain_text("km", timeout=10000)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors
    print("TOC Web acceptance passed")
    browser.close()
