"""Compare only. No approval, task execution or outcome writes. --model requires an authorized synthetic advisory."""
import sys
from playwright.sync_api import sync_playwright, expect

base='http://127.0.0.1:8458'
with sync_playwright() as p:
    browser=p.chromium.launch(channel='chrome')
    page=browser.new_page(viewport={'width':1440,'height':940})
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.route('**/terrain/config',lambda r:r.abort())
    page.goto(base+'/',wait_until='domcontentloaded')
    page.locator('#scenarioTab').click()
    def task():
        return page.request.get(base+'/api/situation').json()['tasks'][0]
    before=task()
    live='--model' in sys.argv
    with page.expect_response('**/api/decisions/compare',timeout=105000) as response:
        page.get_by_text('模型研判' if live else '规则比较',exact=True).click()
    assert response.value.ok,response.value.text()[:150]
    result=response.value.json()
    if live:
        assert result['advice']['pick'] in ('A','B','HOLD')
        trace=result['advice']['managed']
        assert trace['worker']=='toc-advisory' and trace['final'] and trace['session'] and trace['job']
    assert len({item['snapshot'] for item in result['plan']['options']})==2
    assert result['agentEvent']!=result['evidenceId']
    expect(page.locator('.choices button')).to_have_count(2)
    expect(page.locator('.choices [aria-pressed=true]')).to_have_count(0)
    page.reload(wait_until='domcontentloaded')
    page.locator('#scenarioTab').click()
    expect(page.locator('.choices button')).to_have_count(2,timeout=15000)
    if live:
        page.locator('.managed-proof summary').click()
        expect(page.locator('.managed-proof')).to_contain_text(trace['job'][:8])
    page.locator('.decision-chat details summary').click()
    page.locator('[name=buffer]').fill('12')
    expect(page.locator('.choices button')).to_have_count(0)
    after=task()
    assert before['revision']==after['revision']==result['plan']['revision']
    assert before['pickupAt']==after['pickupAt']
    assert before['decisions']==after['decisions']
    print('Scenario comparison independently restored, unchanged revision',after['revision'],
          'prior',result['plan']['recall'],'margin',result['plan']['margin'],
          'provider',result['advice']['model'] if live else 'rules')
    assert not errors,errors
    browser.close()
