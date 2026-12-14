"""Exercise overlapping incidents and verify recovery without sending any live command."""
import sys
from playwright.sync_api import expect, sync_playwright

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="chrome")
    page = browser.new_page(viewport={"width": 1440, "height": 940})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    base = f"http://127.0.0.1:{int(sys.argv[1])}"
    page.goto(base + "/static/storm.html", wait_until="domcontentloaded")

    def click(label):
        with page.expect_response(lambda r: "/api/drills/storm" in r.url and r.request.method == "POST"
                                  and r.request.post_data not in ("null", None), timeout=30000) as sent:
            page.get_by_role("button", name=label, exact=True).first.click()
        response = sent.value
        assert response.ok, response.text()
        result = response.json()
        expect(page.locator("#impact")).to_contain_text(f"影响记录 #{result['revision']}")
        return result

    def card(key):
        return page.locator(f'#responses [data-source="{key}"]')

    page.locator("#start").click()
    expect(card("road")).to_contain_text("待跟进", timeout=30000)
    print(page.url, flush=True)
    click("模拟现场核实通行")
    click("台风升级")
    click("航班延误")
    click("道路封闭")
    state = click("车辆失联")
    expect(page.locator("#response-count")).to_contain_text("待跟进 4")
    expect(page.locator("#options button")).to_have_count(0)
    expect(card("flight")).to_contain_text("航班延误")
    expect(card("weather")).to_contain_text("台风影响")
    expect(card("vehicle")).to_contain_text("联系司机")
    expect(card("road")).to_contain_text("排除原线")
    episode = next(r["episode"] for r in state["impact"]["responses"] if r["key"] == "weather")
    card("weather").get_by_role("button", name="确认跟进").click()
    expect(card("weather")).to_contain_text("A 席接手", timeout=30000)
    click("模拟恢复定位")
    expect(card("vehicle")).to_contain_text("已恢复")
    expect(card("weather")).to_contain_text("已接手")
    expect(page.locator("#options button")).to_have_count(1)
    click("台风减弱")
    expect(card("weather")).to_contain_text("已恢复")
    click("航班恢复")
    expect(card("flight")).to_contain_text("已恢复")
    state = click("台风升级")
    expect(card("weather")).to_contain_text("待跟进")
    request = {"op": "accept", "source": "weather", "seat": "A", "episode": episode, "revision": state["revision"]}
    stale = page.request.post(base + "/api/drills/storm/" + state["run"], data=request)
    assert stale.status == 409
    click("核实恢复通行")
    expect(page.locator("#response-count")).to_contain_text("待跟进 1")
    click("结束关注")
    expect(page.locator("#response-count")).to_contain_text("已恢复 3 · 未解决 1")
    page.reload(wait_until="domcontentloaded")
    expect(card("weather")).to_contain_text("未解决", timeout=12000)
    page.locator("#events button").nth(5).click()
    expect(page.locator("#response-count")).to_contain_text("待跟进 4")
    expect(page.locator("#responses button")).to_have_count(0)
    assert not errors, errors
    browser.close()
