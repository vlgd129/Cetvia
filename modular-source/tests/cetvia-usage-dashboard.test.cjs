const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createUsageDashboard, normalizeBalance } = require('../electron/cetvia-usage-dashboard.cjs')
const token = 'fixture-console-token-not-a-secret'
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const summary = {ok:true,generatedAt:10000,currency:'CNY',totals:{totalTokens:110,inputTokens:100,buckets:{cacheMiss:30,cacheHit:70,cacheWrite:0,output:10},cost:0.01,steps:1,turns:1},conversations:[],credential:'do-not-forward'}
function fixture({ fetchImpl, getAccess, now }={}) {
  const calls=[]
  const reader=createUsageDashboard({local:'D:/fixture/local',getAccess:getAccess??(async()=>({origin:'http://127.0.0.1:3100',token})),now:now??(()=>10000),
    fetchImpl:fetchImpl??(async(url,options)=>{calls.push([url,options]);return Response.json(url.includes('/summary')?summary:url.includes('/series')?{ok:true,buckets:[],totals:{tokens:110},from:0,to:10000}:url.includes('/recent')?{ok:true,entries:[{tokens:110,cacheMiss:30,cacheHit:70,output:10,time:10000,model:'deepseek',cookie:'hidden'}]}:{status:'ready',value:[{currency:'CNY',balance:'10.123456789',token:'hidden'}],bonusWallets:[{currency:'CNY',balance:'0'}]})})})
  return {reader,calls}
}
test('uses fixed authenticated GET routes and does not expose credentials or unrelated fields',async()=>{
  const {reader,calls}=fixture();const result=await reader.read({hours:168})
  assert.equal(result.totals.tokens,110);assert.equal(result.totals.cacheHit,70)
  assert.equal(calls.length,3)
  assert.ok(calls.some(([url])=>url.endsWith('series?hours=168&buckets=48')))
  for(const [url,options] of calls){assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.headers['x-console-token'],token);assert.ok(!url.includes(token))}
  assert.doesNotMatch(JSON.stringify(result),/do-not-forward|hidden|fixture-console-token/)
})
test('coalesces simultaneous reads and rate limits repeated page entries',async()=>{
  const {reader,calls}=fixture();await Promise.all(Array.from({length:10},()=>reader.read()))
  await reader.read();assert.equal(calls.length,3)
})
test('retains previous data and timestamp on errors instead of showing zero',async()=>{
  let tick=10000,down=false
  const {reader}=fixture({now:()=>tick,fetchImpl:async url=>{
    if(down) throw Error('secret-token-in-upstream-error')
    return Response.json(url.includes('/summary')?summary:url.includes('/series')?{ok:true,buckets:[],totals:{}}:{ok:true,entries:[]})
  }})
  await reader.read();tick+=3000;down=true
  const failed=await reader.read();assert.equal(failed.ok,false);assert.equal(failed.stale,true);assert.equal(failed.totals.tokens,110);assert.equal(failed.updatedAt,10000)
  assert.doesNotMatch(JSON.stringify(failed),/secret-token/)
})
test('repeated errors without a successful reading do not report stale data', async () => {
  let tick = 10000
  const { reader } = fixture({
    now: () => tick,
    fetchImpl: async () => Response.json({}, { status: 503 }),
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await reader.read()
    assert.equal(result.ok, false)
    assert.equal(result.stale, false)
    assert.equal(result.totals, undefined)
    tick += 3000
  }
})
test('rejected dashboard responses cancel their unread bodies', async () => {
  for (const options of [{ status: 401 }, { headers: { 'content-length': '1048577' } }]) {
    const cancelled = []
    const { reader } = fixture({
      fetchImpl: async url => new Response(new ReadableStream({
        cancel() { cancelled.push(new URL(url).pathname) },
      }), options),
    })
    assert.equal((await reader.read()).ok, false)
    assert.deepEqual(cancelled.sort(), ['/api/tokens/recent', '/api/tokens/series', '/api/tokens/summary'])
  }
})
test('balance preserves decimal strings, zero and separate bonus wallets; is cached for 60 seconds',async()=>{
  const {reader,calls}=fixture();const b=await reader.balance();await reader.balance()
  assert.equal(b.wallets[0].balance,'10.123456789');assert.equal(b.bonusWallets[0].balance,'0');assert.equal(calls.length,1)
  assert.doesNotMatch(JSON.stringify(b),/hidden/)
})
test('balance failures retain last real wallets and do not become zero',async()=>{
  let tick=10000;let fail=false
  const {reader}=fixture({now:()=>tick,fetchImpl:async()=>{if(fail)return Response.json({}, {status:503});return Response.json({status:'ready',value:[{currency:'CNY',balance:'5.00'}],bonusWallets:[]})}})
  await reader.balance();fail=true;tick+=61000
  const result=await reader.balance();assert.equal(result.ok,false);assert.equal(result.stale,true);assert.equal(result.wallets[0].balance,'5.00')
})
test('account unavailable, signed-out, invalid wallet and unsupported currency are distinct from a zero wallet',()=>{
  assert.equal(normalizeBalance({status:'failed'}).status,'unavailable')
  assert.equal(normalizeBalance({status:'signed-out'}).status,'signed-out')
  assert.throws(()=>normalizeBalance({status:'ready',value:[{currency:'CNY',balance:'Infinity'}],bonusWallets:[]}))
  assert.throws(()=>normalizeBalance({status:'ready',value:[{currency:'BTC',balance:'1'}],bonusWallets:[]}))
})
test('connection changes discard cached data and old in-flight results',async()=>{
  let current='http://127.0.0.1:3100';let release
  const waiting=new Promise(resolve=>release=resolve)
  const {reader}=fixture({getAccess:async()=>({origin:current,token}),fetchImpl:async url=>{
    if(url.startsWith('http://127.0.0.1:3100'))await waiting
    return Response.json(url.includes('/summary')?summary:url.includes('/series')?{ok:true,buckets:[],totals:{}}:{ok:true,entries:[]})
  }})
  const old=reader.read();await new Promise(resolve=>setImmediate(resolve));current='http://127.0.0.1:3101'
  const fresh=await reader.read();release();assert.equal(fresh.ok,true);assert.equal((await old).ok,false)
})
test('malformed summary, auth denial and oversized bodies produce safe actionable errors',async()=>{
  for(const response of [()=>Response.json({ok:true}),()=>Response.json({}, {status:401}),()=>new Response('x',{headers:{'content-length':'1048577'}})]){
    const {reader}=fixture({fetchImpl:async()=>response()});const result=await reader.read();assert.equal(result.ok,false);assert.equal(result.totals,undefined)
  }
})
test('unknown period and route injection use the fixed 24 hour route',async()=>{
  const {reader,calls}=fixture();await reader.read({hours:'24&token=oops',path:'https://example.invalid/'})
  assert.ok(calls.some(([url])=>url.endsWith('series?hours=24&buckets=48')))
  assert.ok(calls.every(([url])=>url.startsWith('http://127.0.0.1:3100/api/tokens/')))
})
test('local empty instance creates no invented counters or new ledger and measured ledger is read only',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cetvia-local-usage-'));const local=path.join(root,'local');await fs.mkdir(local)
  const dbFile=path.join(local,'cetvia-usage.db')
  try{
    const create=()=>createUsageDashboard({local,getAccess:async()=>({ok:false}),now:()=>10000,fetchImpl:async()=>assert.fail('No network')})
    assert.equal((await create().read()).totals,null);await assert.rejects(fs.stat(dbFile),{code:'ENOENT'})
    const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(dbFile)
    db.exec('PRAGMA application_id=1129598293; CREATE TABLE cetvia_dsh_usage (request TEXT PRIMARY KEY,at INTEGER NOT NULL,input INTEGER NOT NULL,output INTEGER NOT NULL) STRICT; INSERT INTO cetvia_dsh_usage VALUES ("fixture",9000,100,20);'.replace('"fixture"',"'fixture'"));db.close()
    const before=await fs.readFile(dbFile);const measured=await create().read()
    assert.equal(measured.totals.tokens,120);assert.equal(measured.totals.cost,null);assert.equal(measured.totals.cacheHit,null);assert.deepEqual(await fs.readFile(dbFile),before)
  }finally{await fs.rm(root,{recursive:true,force:true})}
})
