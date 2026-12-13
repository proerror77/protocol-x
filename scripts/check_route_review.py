"""Exercise two desks and a stale review on the isolated, synthetic review gateway."""
import sys
from uuid import uuid4
from playwright.sync_api import sync_playwright, expect

BASE = 'http://127.0.0.1:8458'
with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome')
    errors = []
    def desk():
        page=browser.new_page(viewport={'width':1440,'height':940})
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('dialog',lambda d:d.accept())
        page.goto(BASE+'/',wait_until='domcontentloaded')
        page.locator('#routeStatus').click()
        return page

    a=desk()
    b=desk()
    def snapshot():
        return a.request.get(BASE+'/api/situation').json()['tasks'][0]

    def post(path,body,code=200):
        result=a.request.post(BASE+'/api/'+path,headers={'Origin':BASE,'X-Toc-Drill':'synthetic'},data=body)
        assert result.status==code,(path,result.status,result.text()[:100])
        return result.json()

    def click(page,text):
        page.get_by_role('button',name=text,exact=True).click(timeout=10000)

    release=a.request.get(BASE+'/api/situation').json()['release']
    task=snapshot()
    samples=[(task,'preview')]
    if task.get('pendingDriverId') or task['dispatchState']!='acknowledged':
        raise RuntimeError('Start with acknowledged synthetic task')
    expect(a.locator('#content')).to_contain_text('行经道路',timeout=15000)
    if task.get('approvedRouteId'):
        click(a,'按任务重算')
    expect(a.locator('.terrain-globe canvas').first).to_be_visible(timeout=15000)
    a.locator('#dim').click()
    click(a,'添加途经点')
    with a.expect_response('**/api/route') as result:
        a.mouse.click(842,244)
    assert result.value.ok
    expect(a.locator('#content')).to_contain_text('路线变更')
    with a.expect_response('**/api/route-proposals') as proposal:
        click(a,'提交路线审阅')
    assert proposal.value.ok,proposal.value.text()
    first=proposal.value.json()
    samples.append((snapshot(),"review"))
    repeated=proposal.value.request.post_data_json
    assert post('route-proposals',repeated)['id']==first['id']
    post('route-proposals',{**repeated,'digest':'0'*64},409)
    post('route-proposals',{**repeated,'nonce':str(uuid4()),'digest':'0'*64},409)
    b.locator('.inspect').first.click(timeout=12000)
    expect(b.locator('#content')).to_contain_text(first['id'][:8],timeout=10000)
    with b.expect_response('**/api/route-proposals/'+first['id']) as reviewed:
        click(b,'批准路线')
    assert reviewed.value.ok,reviewed.value.text()
    expect(a.locator('#content h3')).to_have_text('已批准路线',timeout=14000)
    a.reload(wait_until='domcontentloaded')
    a.locator('#routeStatus').click()
    expect(a.locator('#content h3')).to_have_text('已批准路线',timeout=16000)
    current=snapshot()
    samples.append((current,"approved"))
    assert current['approvedRouteId']==first['id'] and current['revision']==task['revision']+1
    print('Approved and restored',current['revision'],first['routeDigest'][:10],flush=True)
    post('route-proposals/'+first['id'],{'decision':'reject','revision':1},409)
    click(a,'按任务重算')
    with a.expect_response('**/api/route-proposals') as proposal:
        click(a,'提交路线审阅')
    second=proposal.value.json()
    b.locator('.inspect').first.click(timeout=15000)
    expect(b.locator('#content')).to_contain_text(second['id'][:8])
    target='driver-02' if current['driverId']!='driver-02' else 'driver-03'
    def handoff(action,revision):
        post('drill/desk',dict(action=action,revision=revision,peer=target,nonce=str(uuid4())))
    handoff('request',current['revision'])
    try:
        samples.append((snapshot(),'handoff'))
        post('route-proposals/'+second['id'],{'decision':'approve','revision':1},409)
        expect(b.get_by_role('button',name='批准路线')).to_have_count(0,timeout=12000)
        assert all(x['state']=='superseded' for x in snapshot()['proposals'] if x['id'] in [first['id'],second['id']])
    finally:
        handoff('withdraw',current['revision']+1)
    assert not errors,errors
    print('Both proposals invalidated, stale approval denied, handoff withdrawn')
    samples.append((snapshot(),'preview'))
    browser.close()
    if '--evaluate' in sys.argv:
        from evaluate_routes import evaluate
        evaluate(release,samples)
