import test from 'node:test';
import assert from 'node:assert/strict';
import {trafficReviews} from '../web/traffic-review.js';
import {trafficEta} from '../web/traffic-eta.js';

const now=Date.parse('2026-12-14T00:00:00Z');
const at=seconds=>new Date(now+seconds*1000).toISOString();
const id='a'.repeat(64);
const row={id,state:'pending',revision:4,observedAt:at(0),expiresAt:at(180)};
const person={id:'p1',callsign:'服务一组',role:'staff'};
const inbox={items:[row],members:[person]};
const drafts={expiresAt:at(180),options:[
  {scenarioId:'route-id',strategy:'check_route',membershipId:''},
  {scenarioId:'staff-id',strategy:'check_staff',membershipId:person.id},
]};

function setup(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const prior=globalThis.Option;
  globalThis.Option=class {constructor(text,value){Object.assign(this,{text,value});}};
  t.after(()=>{globalThis.Option=prior;});
  const elements=new Map(), requests=[];
  function node(key) {
    if(!elements.has(key)) elements.set(key,{
      hidden:true, textContent:'',value:'',options:[],querySelector:node,
      showModal(){this.open=true;},close(){this.open=false;},
      add(opt){this.options.push(opt);},replaceChildren(){this.options=[];this.value='';},
      classList:{remove(){},toggle(){}},
    });
    return elements.get(key);
  }
  const state={role:'dispatcher',eventId:'hk'};
  const api=(url,options)=>new Promise((resolve,reject)=>requests.push({url,options,resolve,reject}));
  const context=()=>state;
  const reviews=trafficReviews({root:{querySelector:node},api,context,
    alternatives:()=>[{meters:25200,seconds:1600}]});
  reviews.configure(true);
  const field=name=>node('[data-review='+name+']');
  const trigger=node('#map-reviews'),link=node('[data-eta=review]');
  const open=async(data=inbox)=>{
    const done=trigger.onclick();
    requests.at(-1).resolve(data);
    await done;
  };
  const selectMember=()=>{
    field('members').value=person.id;
    field('members').onchange();
  };
  return {node,field,state,api,context,reviews,trigger,link,requests,open,selectMember};
}

test('versioned receipt precedes closure and double clicks cannot duplicate mutations',async t=>{
  const {field,open,requests}=setup(t);
  await open();
  assert.equal(requests[0].url,'/api/events/hk/traffic-reviews');
  assert.equal(field('close').hidden,true);
  await field('close').onclick();
  assert.equal(requests.length,1);
  const ack=field('ack').onclick();
  await field('ack').onclick();
  assert.equal(requests.length,2);
  assert.equal(requests[1].url,'/api/events/hk/traffic-reviews/'+id+'/ack');
  assert.deepEqual(JSON.parse(requests[1].options.body),{revision:4});
  requests[1].resolve({...row,state:'acknowledged',revision:5});
  await ack;
  assert.equal(field('close').hidden,false);
  const close=field('close').onclick();
  assert.deepEqual(JSON.parse(requests[2].options.body),{revision:5});
  assert.ok(requests[2].url.endsWith('/close'));
  requests[2].resolve({...row,state:'closed',revision:6});
  await close;
  assert.equal(field('body').hidden,true);
  assert.match(field('status').textContent,/办结/);
});

test('explicit comparison binds both native scenarios, expiry clears evidence but permits historical receipt',async t=>{
  const {reviews,link,requests,field,selectMember}=setup(t);
  reviews.bind(id);
  const loading=link.onclick();
  requests[0].resolve(inbox);
  await loading;
  assert.equal(field('items').value,id);
  await field('compare').onclick();
  assert.equal(requests.length,1);
  selectMember();
  const compare=field('compare').onclick();
  assert.deepEqual(JSON.parse(requests[1].options.body),{revision:4,membershipId:'p1'});
  assert.ok(requests[1].url.endsWith('/compare'));
  requests[1].resolve(drafts);
  await compare;
  assert.equal(field('options').hidden,false);
  assert.match(field('route').textContent,/OSRM.*25.2.*27/);
  assert.match(field('staff').textContent,/服务一组.*尚未联系/);
  assert.match(field('staff-id').textContent,/staff-id/);
  t.mock.timers.tick(180000);
  assert.equal(field('options').hidden,true);
  assert.equal(field('staff').textContent,'');
  assert.equal(field('planning').hidden,true);
  assert.equal(field('ack').hidden,false);
  await field('compare').onclick();
  assert.equal(requests.length,2);
});

test('late and mismatched results, missing links and identity changes fail closed',async t=>{
  const {reviews,link,requests,field,state,trigger,open,selectMember}=setup(t);
  reviews.bind('b'.repeat(64));
  let work=link.onclick();
  requests[0].resolve(inbox);
  await work;
  assert.equal(field('details').hidden,true);
  assert.equal(field('items').value,'');
  await open();
  selectMember();
  work=field('compare').onclick();
  requests.at(-1).resolve({...drafts,options:[drafts.options[0],drafts.options[0]]});
  await work;
  assert.equal(field('options').hidden,true);
  assert.match(field('status').textContent,/未确认/);
  await open();
  selectMember();
  work=field('compare').onclick();
  state.eventId='other';
  reviews.configure(true);
  assert.equal(requests.at(-1).options.signal.aborted,true);
  requests.at(-1).resolve(drafts);
  await work;
  assert.equal(field('options').hidden,true);
  assert.equal(field('items').options.length,0);
  state.role='staff';
  reviews.configure(true);
  assert.equal(trigger.hidden,true);
  await trigger.onclick();
  assert.equal(requests.length,5);
});

test('another review never borrows the current OSRM alternatives; draft resets on contact change',async t=>{
  const {reviews,requests,field,open,selectMember}=setup(t);
  reviews.bind('d'.repeat(64));
  await open();
  selectMember();
  const work=field('compare').onclick();
  requests.at(-1).resolve(drafts);
  await work;
  assert.match(field('route').textContent,/缺少可关联/);
  field('members').onchange();
  assert.equal(field('options').hidden,true);
});

test('verified ETA opens the exact item and a failed review write leaves the ETA visible',async t=>{
  const {node,api,context,reviews,requests,link}=setup(t);
  const eta=trafficEta({panel:{hidden:false,querySelector:node},api,context,reviews,
    availability:()=>'',draw(){}});
  eta.setRoute({origin:{},destination:{}});
  const response={state:'current',provider:'google_routes',routeKey:'f'.repeat(64),observedAt:at(0),
    expiresAt:at(180),etaAt:at(1200),trafficSeconds:1200,staticSeconds:900,delaySeconds:300,
    needsReview:true,distanceMeters:12000,encodedPolyline:'_p~iF~ps|U_ulLnnqC_mqNvxq`@'};
  for (const reviewStatus of ['pending','unconfirmed']) {
    const work=node('[data-route=eta]').onclick();
    requests.at(-1).resolve({...response,reviewStatus,reviewId:id});
    await work;
    assert.equal(link.hidden,reviewStatus!=='pending');
    assert.match(node('[data-eta=label]').textContent,/到达/);
  }
  assert.match(node('[data-eta=detail]').textContent,/写入未确认/);
  assert.equal(requests.length,2);
});

test('an expired result cannot restore a draft or trigger another request',async t=>{
  const {requests,field,open,selectMember}=setup(t);
  await open();
  selectMember();
  const work=field('compare').onclick();
  t.mock.timers.tick(180001);
  requests[1].resolve(drafts);
  await work;
  assert.equal(field('options').hidden,true);
  assert.equal(field('planning').hidden,true);
  assert.equal(requests.length,2);
  assert.match(field('status').textContent,/未确认/);
});

test('dismissing an inbox cancels a read, and a conflict clears actionable rows',async t=>{
  const {requests,field,open,trigger}=setup(t);
  const late=trigger.onclick();
  field('dismiss').onclick();
  assert.equal(requests[0].options.signal.aborted,true);
  requests[0].resolve(inbox);
  await late;
  assert.equal(field('body').hidden,true);
  await open();
  const work=field('ack').onclick();
  requests.at(-1).reject({status:409});
  await work;
  assert.match(field('status').textContent,/刷新/);
  assert.equal(field('body').hidden,true);
  await field('ack').onclick();
  assert.equal(requests.length,3);
});
