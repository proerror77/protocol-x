import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRequest,comparisonPayload,reply} from '../toc_web/ui/scenario.js';

test('local chat extracts several time fields in one message, including hours and Chinese numerals',()=>{
  assert.deepEqual(parseRequest('十分钟后就绪，最晚一小时零五分钟内到达，集合留五分钟').settings,
    {readyIn:10,deadlineIn:65,buffer:5});
  assert.deepEqual(parseRequest('１０分钟后就绪 ６０分钟内到达 缓冲８分钟').settings,
    {readyIn:10,deadlineIn:60,buffer:8});
  assert.deepEqual(parseRequest('就绪15，时限90，缓冲20').settings,
    {readyIn:15,deadlineIn:90,buffer:20});
});

test('follow-up edits only the requested value and keeps the previous turn unchanged',()=>{
  const first={readyIn:15,deadlineIn:85,buffer:20};
  assert.deepEqual(parseRequest('缓冲改为 5 分钟',first).settings,{...first,buffer:5});
  assert.deepEqual(parseRequest('最晚到达提前十分钟',first).settings,{...first,deadlineIn:75});
  assert.equal(parseRequest('为什么推荐 A？',first).question,true);
  assert.equal(first.buffer,20);
});

test('ambiguous, unsafe or unfeasible chat stays local without authorizing a change',()=>{
  for (const raw of ['11:20 到达','就绪 4 分钟','就绪 120 分钟，最晚 30 分钟到达','集合 -2 分钟',
                     '缓冲 5.5 分钟','把司机换掉','批准方案 B','通知司机十分钟后出发','45分钟','到达60分钟 缓冲45分钟']) {
    assert.ok(parseRequest(raw).error,raw);
  }
});

test('only numerical planning controls, revision and model opt-in leave the composer',()=>{
  const settings={...parseRequest('附近就绪15分钟').settings,raw:'raw user message',name:'operator',prompt:'hold'};
  assert.deepEqual(comparisonPayload(settings,10,false),{revision:10,model:false,readyIn:15,deadlineIn:65,buffer:10});
});

test('follow-up questions use the current decision evidence',()=>{
  const result={plan:{questions:['司机是否已到？'],priorCount:2,margin:7,expectedMinutes:31,
    options:[{code:'A',arrival:'2026-12-14T01:15:00Z'}]}};
  assert.match(reply(result,'还有哪些风险？'),/司机是否已到/);
  assert.match(reply(result,'历史延误是多少？'),/7 分钟/);
  assert.match(reply(result,'几点到达？'),/09:15/);
  assert.equal(parseRequest('如果再晚5分钟出发呢？').settings.readyIn,15);
});
