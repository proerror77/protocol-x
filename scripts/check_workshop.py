"""Verify an isolated Foundry installation in Chrome, optionally while the device accepts the job."""
import os
import sys
from playwright.sync_api import expect, sync_playwright

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="chrome", headless="--show" not in sys.argv)
    page = browser.new_page(viewport={"width": 1512, "height": 970})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto("http://127.0.0.1:18480/workbench/")
    page.locator("#welcome-connect").click()
    page.locator("#login input[type=password]").fill(os.environ["EIGOS_DEV_TOKEN"])
    page.locator("#login").get_by_role("button", name="连接", exact=True).click()
    page.locator("[data-page=solutionViews]").click()
    with page.expect_response(lambda r: "/geo/hk/12/" in r.url and r.ok, timeout=30000):
        page.get_by_role("button", name="打开应用", exact=True).first.click()
    expect(page.locator(".toc-spatial canvas").first).to_be_visible(timeout=20000)
    page.locator('.toc-spatial [data-object="hk-hill"]').click()
    expect(page.locator(".workshop-inspector")).to_contain_text("大帽山")
    if "--show" in sys.argv:
        page.wait_for_event("close", timeout=0)
    else:
        page.locator('[data-id="transfers"]').first.click()
        card = page.locator('.toc-dispatch [data-object="hk-shuttle-01"]')
        expect(card).to_be_visible()
        print(card.inner_text(), flush=True)
        if "--watch" in sys.argv:
            expect(card).to_contain_text("待接单")
            expect(card).to_contain_text("已接单", timeout=120000)
        print(card.inner_text(), flush=True)
        expect(page.locator(".toc-spatial canvas")).to_have_count(0)
        assert not errors, errors
    browser.close()
