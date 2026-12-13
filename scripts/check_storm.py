"""Chrome acceptance for an isolated, synthetic-only storm runtime."""
import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome")
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    errors = []
    writes = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: writes.append(r.url) if r.method != "GET" else None)
    page.goto(f"http://127.0.0.1:{int(sys.argv[1])}/static/storm.html", wait_until="domcontentloaded")

    def click(label, result):
        page.get_by_role("button", name=label, exact=True).first.click(timeout=10000)
        expect(page.locator("#notice")).to_contain_text(result, timeout=25000)

    click("新建演练", "路口断流")
    expect(page.locator("#coverage")).to_contain_text("3 / 4")
    click("模拟现场核实通行", "通行")
    expect(page.locator("#options article")).to_have_count(3)
    click("提交审阅", "待审阅")
    click("道路封闭", "原方案已失效")
    expect(page.locator("#impact")).to_contain_text("建议绕行")
    expect(page.locator("#options button")).to_have_count(1)
    click("核实恢复通行", "核实道路通行")
    expect(page.locator("#impact")).to_contain_text("重新评估")
    expect(page.locator("#options button")).to_have_count(3)
    click("台风升级", "原方案已失效")
    expect(page.locator("#impact")).to_contain_text("复核台风影响")
    expect(page.get_by_text("批准演练时间")).to_have_count(0)
    click("提交审阅", "待审阅")
    click("批准演练时间", "已写入")
    expect(page.locator("#evidence")).to_contain_text("MDN 读回 v2")
    click("模拟下发", "待确认")
    click("B 席接管", "待现场确认")
    click("模拟确认已停止", "现场已模拟停止")
    click("推进 6 分钟", "推进")
    expect(page.locator("#sources")).to_contain_text("已过期")
    click("结束关注", "已结束关注")
    count = len(writes)
    page.locator("#events button").nth(1).click()
    expect(page.locator("#mode")).to_contain_text("只读回放")
    expect(page.locator("#options button")).to_have_count(0)
    assert len(writes) == count and all("/api/drills/storm" in url for url in writes)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#decision")).to_contain_text("已结束关注")
    for width in (1440, 1024, 390):
        page.set_viewport_size({"width": width, "height": 900})
        assert page.evaluate("document.documentElement.scrollWidth") <= width
    assert not errors, errors
    browser.close()
