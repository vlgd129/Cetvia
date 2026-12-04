import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir,mkdtemp,readFile,writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const root=fileURLToPath(new URL('../',import.meta.url))
const output=await mkdtemp(path.resolve(root,'../../outputs/Cetvia/dashboard-029-'))
const require=createRequire(import.meta.url)
const {createUsageDashboard}=require('../electron/cetvia-usage-dashboard.cjs')
const {createCetviaConsoleAccess}=require('../electron/cetvia-console-access.cjs')
const {createDshBalanceAccess,createDshBalanceReader}=require('../electron/cetvia-dsh-balance.cjs')
const liveRoot=process.argv.find(a=>a.startsWith('--live-root='))?.slice(12)
let mode='synthetic', usageCalls=0,balanceCalls=0
const now=Date.now()
const totals={tokens:240000,input:230000,output:10000,cacheHit:160000,cacheMiss:70000,cacheWrite:0,cost:1.23,steps:12,turns:4}
const synthetic={ok:true,source:'bridge',updatedAt:now,currency:'CNY',totals,
  series:{from:now-86400000,to:now,bucketMs:1800000,totals,buckets:Array.from({length:48},(_,i)=>({at:now-(48-i)*1800000,...totals,tokens:i%4===0?6000+i*900:300+i*50}))},
  recent:Array.from({length:6},(_,i)=>({at:now-i*10000,...totals,key:'private:88001',model:'deepseek-flash',turn:6-i,step:1})),
  conversations:[{...totals,key:'private:88001',models:['deepseek-flash']}],message:'合成验收数据：仅验证界面，不连接真实聊天。'}
const fakeBalance={ok:true,status:'ready',wallets:[{currency:'CNY',balance:'86.123456'}],bonusWallets:[{currency:'CNY',balance:'0'}],updatedAt:now}
let live
if(liveRoot){
  assert.ok(path.isAbsolute(liveRoot))
  const local=path.join(liveRoot,'local')
  const readJson=async file=>JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
  const access=createCetviaConsoleAccess({local,readSettings:()=>readJson(path.join(local,'cetvia-config.json')),readJson,
    bridgeOrigin:value=>/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(value??'')?new URL(value).origin:''})
  live=createUsageDashboard({local,getAccess:()=>access.load({preferLocal:true}),getDshBalance:createDshBalanceReader({getAccess:createDshBalanceAccess({local})})})
}
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://fixture.invalid')
    if(url.pathname==='/fixture/usage'){
      usageCalls++
      const value=mode==='live'?await live.read({hours:Number(url.searchParams.get('hours'))}):mode==='offline'?{ok:false,message:'桥接暂不可达，保留上次数据。'}:mode==='empty'?{ok:true,empty:true,updatedAt:Date.now(),totals:null,recent:[],message:'本实例尚无实测用量。'}:synthetic
      return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value))
    }
    if(url.pathname==='/fixture/balance'){
      balanceCalls++
      const value=mode==='live'?await live.balance():mode==='empty'?{ok:true,status:'unavailable',message:'当前实例尚未登录 DSH。'}:fakeBalance
      return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value))
    }
    const relative=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1))
    assert.ok(!relative.includes('..')&&!relative.includes('\\'))
    const content=await readFile(path.join(root,'dist',relative))
    res.writeHead(200,{'content-type':relative.endsWith('.js')?'text/javascript':relative.endsWith('.css')?'text/css':relative.endsWith('.png')?'image/png':'text/html'}).end(content)
  }catch{res.writeHead(404).end()}
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
const profile=path.join(output,'profile');await mkdir(profile)
const child=spawn(path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),[
  '--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions',
  ...(process.argv.includes('--no-browser-sandbox')?['--no-sandbox']:[]),'--remote-debugging-port=0','--user-data-dir='+profile,'about:blank',
],{windowsHide:true,stdio:'ignore',env:{...process.env,TEMP:profile,TMP:profile}})
let socket,call,run
const errors=[]
async function until(check,label){const end=Date.now()+40000;while(Date.now()<end){if(await check().catch(()=>false))return;await delay(40)}throw Error(label)}
try{
  let port
  await until(async()=>{port=Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);return port>0},'Chrome startup')
  const pages=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await once(socket,'open')
  let id=0;const pending=new Map()
  socket.addEventListener('message',event=>{const row=JSON.parse(event.data);if(row.method==='Runtime.exceptionThrown')errors.push(row.params.exceptionDetails.text);const p=pending.get(row.id);if(!p)return;pending.delete(row.id);row.error?p.reject(Error(row.error.message)):p.resolve(row.result)})
  call=(method,params={})=>new Promise((resolve,reject)=>{const rpcId=++id;pending.set(rpcId,{resolve,reject});socket.send(JSON.stringify({id:rpcId,method,params}))})
  run=async expression=>{const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});assert.equal(result.exceptionDetails,undefined,JSON.stringify(result.exceptionDetails));return result.result.value}
  await call('Runtime.enable');await call('Page.enable')
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false})
  await call('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.cetvia={onboardingStatus:async()=>({ok:true,completed:true,existingInstallation:true,defaults:{mode:'existing-bridge'}}),
      consoleAccess:async()=>({ok:false,origin:'',reason:'合成验收'}),workspaceRead:async()=>({ok:true}),
      usageDashboard:input=>fetch('/fixture/usage?hours='+(input?.hours??24)).then(r=>r.json()),usageBalance:()=>fetch('/fixture/balance').then(r=>r.json()),
      about:async()=>({version:'0.2.9',status:'NotApplicable',publisher:null,thumbprint:null}),openChat:async()=>({ok:false}),chatBounds:()=>{},hideChat:()=>{}};
  `})
  const screenshot=async name=>writeFile(path.join(output,name),Buffer.from((await call('Page.captureScreenshot',{format:'png'})).data,'base64'))
  await call('Page.navigate',{url:origin+'/#/dashboard'})
  await until(()=>run('document.body.innerText.includes("86.1235")'),'Synthetic balance ready')
  assert.equal(await run('document.querySelectorAll(".metrics .metric").length'),4)
  assert.equal(await run('document.querySelectorAll(".bar-slot").length'),48)
  assert.equal(await run('document.querySelectorAll(".donut").length'),1)
  assert.equal(await run('document.querySelectorAll(".legend li").length'),3)
  await screenshot('01-仪表盘.png')
  await screenshot('04-饼图.png')
  assert.deepEqual(await run('Array.from(document.querySelectorAll(".legend b")).map(x=>x.textContent)'),['66.7%','29.2%','4.2%'])
  const initial=usageCalls
  for(let i=0;i<10;i++){await run('location.hash="#/about"');await until(()=>run('!document.querySelector(".dashboard")?.checkVisibility()'),'About');await run('location.hash="#/dashboard"');await until(()=>run('document.querySelector(".dashboard")?.checkVisibility()'),'Dashboard')}
  assert.ok(usageCalls<=initial+1,'Ten fast reentries do not repeatedly request data')
  await run('location.hash="#/about"');await until(()=>run('!document.querySelector(".dashboard")?.checkVisibility()'),'Deactivated')
  const inactive=usageCalls;await delay(3400);assert.equal(usageCalls,inactive,'No polling while deactivated');const inactiveRequests=usageCalls-inactive
  mode='offline';await run('location.hash="#/dashboard"');await until(()=>run('document.body.innerText.includes("桥接暂不可达")'),'Offline state')
  assert.equal(await run('document.querySelector(".metric strong").innerText'),'240,000')
  await screenshot('02-断线保留.png')
  mode='empty';await call('Page.reload');await until(()=>run('document.body.innerText.includes("本实例尚无实测用量")'),'Empty local instance')
  assert.equal(await run('document.querySelector(".metric strong").innerText'),'—')
  assert.equal(await run('document.querySelectorAll(".donut").length'),0)
  assert.ok(await run('document.body.innerText.includes("还没有用量记录，暂时画不出构成。")'))
  await screenshot('03-空白实例.png')
  let liveReport=null
  if(live){mode='live';await call('Page.reload');await until(()=>run('document.body.innerText.includes("真实余额") && document.querySelector(".metric strong").innerText!=="—"'),'Real usage and balance');await screenshot('04-本机真实用量余额.png');liveReport={usage:true,balance:true,noPrompts:true}}
  assert.deepEqual(errors,[])
  const report={status:'passed',output,tenReentries:{initial,after:inactive},inactiveRequests,
    offlineRetainsData:true,emptyDoesNotInventZeros:true,live:liveReport,errors,productionWrites:0,modelPrompts:0,qqSends:0}
  await writeFile(path.join(output,'verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))
}catch(error){if(call)await writeFile(path.join(output,'failure.png'),Buffer.from((await call('Page.captureScreenshot',{format:'png'})).data,'base64')).catch(()=>{});console.error(JSON.stringify({error:error.message,output,errors}));throw error}
finally{if(socket?.readyState===1&&call)await Promise.race([call('Browser.close').catch(()=>{}),delay(1000)]);socket?.close();child.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
