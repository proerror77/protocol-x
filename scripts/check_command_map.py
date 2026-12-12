"""Run against a local synthetic demo with Chrome and Python Playwright."""
import sys
import time

from playwright.sync_api import sync_playwright


def simulate_aircraft(route):
    now = time.time()
    route.fulfill(json={
        "status": "ok", "retry_in": 240, "snapshot": now,
        "aircraft": [{
            "uid": "abc124", "callsign": "TEST07", "latitude": 22.342, "longitude": 114.03,
            "heading": 80, "observed": now - 87, "expires": now + 3, "ground": False, "altitude": 2500,
        }],
    })


def verify(page, port):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/golf-hkg-dispatch-demo/opensky", simulate_aircraft)
    page.goto(f"http://127.0.0.1:{port}/?event=golf-hkg-dispatch-demo", wait_until="domcontentloaded")
    page.locator(".air-symbol").click(timeout=15000)
    assert "TEST07" in page.locator(".leaflet-popup").inner_text()
    page.locator(".air-symbol").wait_for(state="detached", timeout=6000)
    assert "过期" in page.locator("#map-air").inner_text()
    assert page.locator(".tak-pin").count() == 0

    page.locator(".task-card").nth(1).click()
    page.locator("#map-check").click()
    assert "故障换车" in page.locator("#message-text").input_value()
    ref = page.locator("#subject-select").input_value()
    page.locator(".task-card").first.click()
    assert ref and page.locator("#subject-select").input_value() == ref
    page.locator("#map-expand").click()
    page.locator(".tactical-sidebar").wait_for()
    page.locator("nav [data-view=overview]").click()
    page.select_option("#event-select", "conference-demo")
    page.wait_for_function("document.querySelector('#map-air').innerText.includes('未启用')")
    assert not page.locator("#message-text").input_value()
    for width in [1280, 1024, 768, 390]:
        page.set_viewport_size({"width": width, "height": 820})
        assert page.evaluate("document.documentElement.scrollWidth") <= width
        assert page.locator("#tactical-map-canvas").bounding_box()["height"] >= 300
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        verify(browser.new_page(viewport={"width": 1440, "height": 900}), int(sys.argv[1]))
        browser.close()
