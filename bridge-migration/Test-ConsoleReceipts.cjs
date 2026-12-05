'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const test = require('node:test');
const {createConsoleReceipts} = require('./console-receipts.cjs');
const codec = require('../whale-framework/portable/chat/tool-receipts.cjs');

const session='example', key='private:101', turn=3;
function fixture(){
  const tracker = createConsoleReceipts(codec);
  const event=(type,data={},sid=session,k=key)=>tracker.observe(sid,k,{type,data:{turn,...data}});
  const user=rid=>event('user/message',{source:{kind:'user',rpcId:rid}});
  const end=()=>event('turn/end',{reason:{kind:'completed'}});
  const tool=(name,callId,result)=>{
    event('tool/call',{step:1,callId,name,arguments:{token:'never-project'}});
    event('tool/result',{step:1,message:{source:{kind:'tool',callId},role:'tool',content:[{type:'text',text:JSON.stringify(result)}]}});
  };
  return {tracker,event,user,end,tool};
}
test('uses the exact submitted ID even after another request is admitted for the same key',()=>{
  const {tracker,event,user,end,tool}=fixture(), first=randomUUID(), second=randomUUID();
  tracker.submit(session,key,first);tracker.submit(session,key,second);
  event('turn/start');user(first);
  const id=tracker.sent(key), alien=tracker.sent('private:202');
  tool('dy_search','search','secret query');
  tool('qq_say_panel','panel',{ok:true,delivered:true,panelDeliveryId:id});
  tool('qq_say_panel','alien',{ok:true,delivered:true,panelDeliveryId:alien});
  const result=end();
  assert.equal(result.requestId,first);
  assert.deepEqual(result.panelIds,[id]);
  assert.deepEqual(result.toolReceipts.map(row=>row.name),['dy_search','qq_say_panel','qq_say_panel']);
  assert.ok(!JSON.stringify(result).includes('secret') && !JSON.stringify(result).includes('never-project'));
});
test('ambiguous, unknown, interrupted or wrong-session input never acquires another turn’s receipts',()=>{
  for (const kind of ['mixed','duplicate','wrong-session','wrong-key','unsubmitted','reconnect','rejected']){
    const {tracker,event,user,end,tool}=fixture(), rid=randomUUID();
    tracker.submit(kind==='wrong-session'?'other':session,kind==='wrong-key'?'private:202':key,rid);
    event('turn/start');user(kind==='unsubmitted'?randomUUID():rid);
    if(kind==='mixed')user(randomUUID());
    if(kind==='duplicate')user(rid);
    tool('memory_search','fixture',{});
    if(kind==='reconnect')tracker.reset();
    if(kind==='rejected')tracker.reject(rid);
    assert.equal(end(),undefined,kind);
  }
});
test('pairing receipts are stripped to allowed fields, require request proof, and cannot link invented or cross-key panel IDs',()=>{
  const {tracker,event,user,end}=fixture(), rid=randomUUID(), id=tracker.sent(key);
  tracker.submit(session,key,rid);
  event('turn/start');user(rid);
  event('assistant/message',{cetviaPairedReceipts:[{name:'dy_search',status:'done',count:3,query:'discard'},{}],
    cetviaPanelDeliveries:[id,tracker.sent('private:202'),randomUUID()]});
  assert.deepEqual(end(),{requestId:rid,key,toolReceipts:[{name:'dy_search',status:'done',count:3}],panelIds:[id]});
});

