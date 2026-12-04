import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createExistingBridgeDialogue } from '../integrated/existing-bridge.mjs';

async function fixture(t) {
  const root=await mkdtemp(path.join(tmpdir(),'cetvia-http-history-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config=path.join(root,'config.json'),chatLog=path.join(root,'chat.jsonl');
  await writeFile(config,JSON.stringify({ownerQQ:'810061',consoleToken:'synthetic-http-history-token'}));
  await writeFile(chatLog,'not JSON, and must never be read by the HTTP history adapter');
  const rows=[]; const calls=[]; const state={historyStatus:200};
  let clock=1000;
  const dialogue=createExistingBridgeDialogue({origin:'http://127.0.0.1:3100',bridgeConfig:config,chatLog}, {
    now:()=>clock,
    fetchImpl:async(url,options)=>{
      calls.push({path:url.pathname,query:url.search,method:options.method??'GET',headers:options.headers,body:options.body});
      if(url.pathname==='/api/console/messages')return Response.json({ok:state.historyStatus===200,messages:rows},{status:state.historyStatus});
      if(url.pathname==='/api/panel/conn')return Response.json({ok:true,bridge:true,dshReady:true});
      if(url.pathname==='/api/console/turn-state')return Response.json({ok:true,key:'private:810061',state:'delivered'});
      if(url.pathname==='/api/console/notify-ai')return Response.json({ok:true,key:'private:810061',requestId:'console-029-fixture'});
      assert.fail('Unexpected route');
    },
  });
  t.after(()=>dialogue.close());
  return {dialogue,rows,calls,state,advance:ms=>{clock+=ms}};
}
test('existing history is an authenticated owner-scoped HTTP GET, maps source.channel and ignores the local file',async t=>{
  const {dialogue,rows,calls}=await fixture(t);
  rows.push({id:'panel-old',role:'assistant',text:'合成面板历史',at:100,source:{channel:'console'}},
    {id:'qq-old',role:'assistant',text:'合成QQ历史不可串入',at:100,source:{channel:'qq'}});
  const result=await dialogue.state();
  assert.equal(result.connected,true);assert.deepEqual(result.messages.map(row=>row.text),['合成面板历史']);
  assert.equal(result.historyUnscoped,true);
  const request=calls.find(row=>row.path==='/api/console/messages');
  assert.equal(request.method,'GET');assert.equal(request.query,'?limit=200&key=private%3A810061');
  assert.equal(request.headers['x-console-token'],'synthetic-http-history-token');
  assert.doesNotMatch(JSON.stringify(result),/synthetic-http-history-token|not JSON/);
});
test('a new correlated HTTP reply displays, confirms delivery and releases busy without any second send',async t=>{
  const {dialogue,rows,calls}=await fixture(t);
  await dialogue.state();await dialogue.send('合成测试，不会触及真实账号');
  assert.equal((await dialogue.state()).delivery,'awaiting-log');
  rows.push({id:'new-reply',role:'assistant',text:'合成回复',at:200,source:{channel:'console'},requestId:'console-029-fixture'});
  const result=await dialogue.state();
  assert.deepEqual(result.messages.map(row=>row.text),['合成回复']);
  assert.equal(result.delivery,'reply-observed');assert.equal(result.busy,false);
  assert.equal(calls.filter(row=>row.method==='POST').length,1);
});
test('a long multibyte history stays connected and permits one send', async t => {
  const { dialogue, rows, calls } = await fixture(t);
  for (let id = 1; id <= 200; id++) {
    rows.push({ id: String(id), role: 'assistant', text: '聊天历史🌊'.repeat(90),
      at: id, source: { channel: 'console' } });
  }
  assert.ok(Buffer.byteLength(JSON.stringify(rows)) > 64 * 1024);
  const state = await dialogue.state();
  assert.equal(state.connected, true);
  assert.equal(state.messages.length, 200);
  await dialogue.send('合成消息');
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('unchanged HTTP snapshots keep message IDs and missing replies become accepted-no-reply',async t=>{
  const {dialogue,rows,advance}=await fixture(t);
  rows.push({id:'old',role:'assistant',text:'合成旧回复',at:10,source:{channel:'console'}});
  await dialogue.state();await dialogue.send('没有即时回复的合成消息');
  advance(30001);
  const result=await dialogue.state();assert.equal(result.delivery,'accepted-no-reply');assert.equal(result.busy,false);
  assert.deepEqual(result.messages.map(row=>row.id),['old']);
});
test('HTTP history failure is explicit and cannot silently fall back to unrelated local history',async t=>{
  const {dialogue,state}=await fixture(t);state.historyStatus=503;
  const result=await dialogue.state();assert.equal(result.connected,false);assert.equal(result.error,'CHAT_HISTORY_UNAVAILABLE');
  await assert.rejects(dialogue.send('不得发送'),{code:'CHAT_HISTORY_UNAVAILABLE'});
});
