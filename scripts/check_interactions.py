"""Local rehearsal. Only replays synthetic CoT and compares Scenarios. No field orders."""
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect

base='http://127.0.0.1:8458'
with sync_playwright() as runtime:
    browser=runtime.chromium.launch(channel='chrome')
    page=browser.new_page(viewport={'width':1440,'height':940})
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.goto(base+'/',wait_until='domcontentloaded')
    def task():
        return page.request.get(base+'/api/situation').json()['tasks'][0]
    # Wait for the actual UI to load its first snapshot before exercising the drill.
    page.locator('#tasks option').first.wait_for(state='attached',timeout=45000)
    initial=task()
    page.locator('#replayCot').click(timeout=15000)
    expect(page.locator('#cotState')).to_contain_text('3 条',timeout=65000)
    page.locator('#globe:not(.warming) .terrain-globe canvas').first.wait_for(timeout=40000)
    def click_tool(tool):
        page.locator('[data-tool="'+tool+'"]').click(timeout=6500)
    compass=page.locator('[data-tool=compass]')
    click_tool('right')
    page.wait_for_function("Number(document.querySelector('[data-tool=compass]').dataset.heading)>10",timeout=7500)
    angle=compass.get_attribute('data-heading')
    pitch=compass.get_attribute('data-pitch')
    click_tool('tiltUp')
    expect(compass).not_to_have_attribute('data-pitch',pitch)
    click_tool('orbit')
    box=page.locator('#globe').bounding_box()
    x=box['x']+box['width']*.42
    y=box['y']+box['height']*.53
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x+72,y+20,steps=5)
    page.mouse.up()
    expect(compass).not_to_have_attribute('data-heading',angle)
    print('3D orbit',angle,compass.get_attribute('data-heading'),flush=True)
    click_tool('orbit')
    click_tool('north')
    expect(compass).to_have_attribute('data-heading','0')
    page.locator('#fit').click()
    for host,actor in [('globe','03'),('flat','01')]:
        if host=='flat':
            page.locator('#dim').click()
            page.locator('#fit').click()
        pin=page.locator('#'+host+' .operator-pin[data-operator="driver-'+actor+'"]')
        pin.click(timeout=60000)  # CoT must pass through the next published batch.
        expect(page.locator('#contact')).to_have_text('HK-'+actor)
        expect(page.locator('#fieldLink')).to_have_attribute('href','/?operator=driver-'+actor)
        print(host,'contact',actor,flush=True)
    page.locator('#locatePeer').click()
    page.locator('#fit').click()
    page.locator('[data-tab=routes]').click()
    href=page.locator('.google-maps a').get_attribute('href')
    assert urlparse(href).hostname=='www.google.com'
    assert set(parse_qs(urlparse(href).query))=={'api','origin','destination','travelmode'}
    page.locator('#scenarioTab').click()
    ask=page.locator('#decisionMessage')
    ask.fill('10 分钟后就绪，65 分钟内到达，集合留 5 分钟')
    with page.expect_response('**/decisions/compare',timeout=75000) as comparison:
        ask.press('Enter')
    assert comparison.value.ok,comparison.value.status
    params=comparison.value.request.post_data_json
    assert params==dict(readyIn=10,deadlineIn=65,buffer=5,revision=initial['revision'],model=False),params
    expect(page.locator('.choices button')).to_have_count(2)
    ask.fill('为什么推荐 A？')
    ask.press('Enter')
    expect(page.locator('.decision-log .agent-line').last).to_be_visible()
    assert not page.locator('.choices [aria-pressed=true]').count()
    assert task()['revision']==initial['revision']
    assert not errors,errors
    print('Google route parameters, chat, follow-up, no approval. Revision',initial['revision'])
    browser.close()
