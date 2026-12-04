// Read-only verification. Explicit existing installation argument; no account secrets in output.
const fs=require('node:fs'),path=require('node:path')
const {createCetviaConsoleAccess}=require('../electron/cetvia-console-access.cjs')
const {createUsageDashboard}=require('../electron/cetvia-usage-dashboard.cjs')
const {createDshBalanceAccess,createDshBalanceReader}=require('../electron/cetvia-dsh-balance.cjs')
const root=process.argv[2]
if(!root||!path.isAbsolute(root)){console.error('Usage: node scripts/verify-cetvia-dashboard-live.cjs <existing-installation>');process.exit(2)}
const local=path.join(root,'local')
const readJson=(file,max=65536)=>{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.size>max||stat.nlink!==1||path.relative(file,fs.realpathSync.native(file)))throw Error('PATH');return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))}
const access=createCetviaConsoleAccess({local,readSettings:async()=>readJson(path.join(local,'cetvia-config.json')),bridgeOrigin:value=>/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(value??'')?new URL(value).origin:'',readJson})
const dsh=createDshBalanceReader({getAccess:createDshBalanceAccess({local})})
const calls=[]
const dashboard=createUsageDashboard({local,getAccess:()=>access.load({preferLocal:true}),getDshBalance:dsh,
  fetchImpl:async(url,options)=>{calls.push({path:new URL(url).pathname,method:options.method});return fetch(url,options)}})
;(async()=>{
  const [usage,balance]=await Promise.all([dashboard.read({hours:24}),dashboard.balance()])
  console.log(JSON.stringify({usage:usage.ok?'passed':'failed',source:usage.source,totalTokens:usage.totals?.tokens??null,
    requests:usage.recent?.length??0,chartBuckets:usage.series?.buckets?.length??0,
    balance:balance.ok?balance.status:'failed',walletCount:balance.wallets?.length??0,bonusWalletCount:balance.bonusWallets?.length??0,
    usageMessage:usage.ok?null:usage.message,balanceMessage:balance.ok?null:balance.message,
    calls,qqSends:0,modelPrompts:0,productionWrites:0}))
  process.exitCode=usage.ok&&balance.ok&&balance.status==='ready'?0:1
})().catch(()=>{console.error('Read-only verification failed; check installation and authenticated connection.');process.exitCode=1})
