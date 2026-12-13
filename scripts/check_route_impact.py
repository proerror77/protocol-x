"""Integration acceptance. Requires #36, isolated MDN, Chrome and local HK OSRM."""
import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="chrome")
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    page.set_default_timeout(30000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{int(sys.argv[1])}/?view=tactical", wait_until="domcontentloaded")
    page.locator("#map-route").click()
    page.locator('[data-route="example"]').click()
    page.locator('[data-route="impact"]').click()
    page.wait_for_url("**/storm.html?run=*", wait_until="domcontentloaded")
    print(page.url, flush=True)

    def action(label, response):
        page.get_by_role("button", name=label, exact=True).first.click()
        expect(page.locator("#impact")).to_contain_text(response, timeout=30000)

    expect(page.locator("#impact")).to_contain_text("静态路网", timeout=15000)
    action("模拟现场核实通行", "重新评估")
    action("提交审阅", "持续监测")
    action("道路封闭", "建议绕行")
    expect(page.locator("#options button")).to_have_count(1)
    expect(page.locator("#options")).to_contain_text("路网候选")
    print(page.locator("#options").inner_text(), flush=True)
    action("核实恢复通行", "重新评估")
    expect(page.get_by_text("批准演练时间")).to_have_count(0)
    action("道路封闭", "建议绕行")
    page.get_by_role("button", name="提交审阅", exact=True).click()
    page.get_by_role("button", name="批准演练时间").click()
    expect(page.locator("#evidence")).to_contain_text("MDN 读回 v2", timeout=30000)
    page.get_by_role("button", name="模拟下发").click()
    expect(page.locator("#decision")).to_contain_text("待确认", timeout=30000)
    action("路口断流", "核对停止回执")
    action("模拟确认已停止", "补充核实")
    action("结束关注", "已归档")
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#impact")).to_contain_text("已归档", timeout=10000)
    page.locator("#events button").nth(3).click()
    expect(page.locator("#impact")).to_contain_text("建议绕行")
    expect(page.locator("#options button")).to_have_count(0)
    assert not errors, errors
    browser.close()
