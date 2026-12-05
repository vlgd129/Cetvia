import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatTrials } from '../cetviabridge/abilities/chat-trial.mjs';

test('direct trials report native structured counts and do not trust plugin recovery metadata', async () => {
  const trial = createChatTrials({ local: '', native: new Map(), abilities: {} });
  const result = await trial.run([{ name: 'dy_search', label:'搜索', search:true,
    execute: async () => ({content:[{type:'text',text:'示例'}], _meta:{cetviaResultCount:0}}) }], 'dy_search', {});
  assert.deepEqual(result.receipt, {name:'dy_search',label:'抖音搜索',summary:'找到 0 条'});
  const plugin = await trial.run([{ name:'sample', label:'示例计算', execute:async () => ({isError:true,content:[], 
    _meta:{cetviaResultCount:42,cetviaSearchVerification:'70225d01-e6b5-4242-b5f8-347aa50c472e'}}) }], 'sample', {});
  assert.deepEqual(plugin.receipt,{name:'sample',label:'示例计算',summary:'执行失败'});
  assert.equal(plugin.verification,undefined);
  const failed = await trial.run([{ name:'sample', label:'示例计算', execute(){throw Error('private-detail');} }], 'sample', {});
  assert.equal(failed.receipt.summary,'执行失败');
  assert.doesNotMatch(JSON.stringify(failed), /private-detail/);
});
