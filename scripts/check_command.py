"""Exercise-only. Mutates the single synthetic transfer and uses Chrome fake audio."""
from uuid import uuid4
from playwright.sync_api import sync_playwright, expect

base = 'http://127.0.0.1:8457'
with sync_playwright() as runtime:
    browser = runtime.chromium.launch(channel='chrome', args=['--use-fake-device-for-media-stream',
                                                              '--use-fake-ui-for-media-stream'])
    errors = []
    def open_page(suffix=''):
        page = browser.new_page(viewport={'width':1440,'height':900} if not suffix else {'width':390,'height':844})
        page.on('pageerror',lambda err:errors.append(str(err)))
        page.on('dialog',lambda d:d.accept())
        page.goto(base+suffix, wait_until='domcontentloaded')
        expect(page.locator('#contact')).to_contain_text('HK-', timeout=10000)
        return page

    desk = open_page()
    state = lambda: desk.request.get(base+'/api/drill/desk').json()
    before = state()
    original = before['task']['driverId']
    target, other = sorted(set(before['people'])-{original})
    old = open_page('/?operator='+original)
    new = open_page('/?operator='+target)
    third = open_page('/?operator='+other)
    name = before['people'][target]['callsign']
    desk.locator('.person').filter(has_text=name).click()
    def message(sender,receiver,text):
        sender.locator('#compose').fill(text)
        sender.locator('#chat button').click()
        expect(receiver.locator('#thread')).to_contain_text(text, timeout=9000)
    tag = uuid4().hex[:6]
    message(desk,new,'演练确认可用性 '+tag)
    message(new,desk,'可以接替 '+tag)
    expect(third.locator('#thread')).not_to_contain_text(tag)
    for page in (desk,new):
        page.locator('#listen').click()
        expect(page.locator('#talk')).to_be_enabled()
    new.evaluate("""() => {
      const start=AudioBufferSourceNode.prototype.start;
      window.samples=0;
      AudioBufferSourceNode.prototype.start=function(...args) {
        if(this.buffer.getChannelData(0).some(x=>Math.abs(x)>0.001)) window.samples+=this.buffer.length;
        return start.apply(this,args);
      };
    }""")
    desk.bring_to_front()
    desk.locator('#talk').hover()
    desk.mouse.down()
    try:
        new.wait_for_function('window.samples > 2048',timeout=9000)
        print('Remote playback samples', new.evaluate('window.samples'),flush=True)
    finally:
        desk.mouse.up()
    for page in (desk,new):
        page.locator('#listen').click()
    desk.locator('#handoff button').click()
    expect(old.locator('#handoff button')).to_contain_text('已停止', timeout=9000)
    pending = state()['task']
    assert pending['driverId']==original and pending['pendingDriverId']==target
    def reject(actor,verb,revision):
        response = desk.request.post(base+'/api/drill/'+actor,headers={'Origin':base,'X-Toc-Drill':'synthetic'},
          data={'action':verb,'revision':revision,'nonce':str(uuid4()),'peer':target})
        assert response.status==409, response.status
    reject(other,'release',pending['revision'])
    reject('desk','withdraw',before['task']['revision'])
    old.locator('#handoff button').click()
    expect(new.locator('#handoff button')).to_have_text('确认收到任务',timeout=9000)
    reject(target,'accept',pending['revision']+1)
    reject(original,'release',pending['revision'])
    new.locator('#handoff button').click()
    expect(new.locator('#handoff button')).to_have_text('确认接单',timeout=9000)
    new.locator('#handoff button').click()
    expect(desk.locator('#handoffState')).to_have_text(name+' 已接单',timeout=9000)
    expect(desk.locator('#content')).to_contain_text(name,timeout=15000)
    after = state()['task']
    assert after['driverId']==target and after['revision']==before['task']['revision']+3
    assert after['dispatchState']=='acknowledged' and not after.get('pendingDriverId')
    assert not errors,errors
    print('Committed',original,'->',target,'v',after['revision'])
    browser.close()
