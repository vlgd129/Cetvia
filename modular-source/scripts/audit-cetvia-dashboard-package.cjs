const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const asar=require('@electron/asar')
const {createDshBalanceAccess,createDshBalanceReader}=require('../electron/cetvia-dsh-balance.cjs')
const {normalizeBalance}=require('../electron/cetvia-usage-dashboard.cjs')
const stage=process.argv[2], existing=process.argv[3]
assert.ok(path.isAbsolute(stage))
const app=path.join(stage,'resources/app.asar')
const files=['electron/cetvia-dsh-balance.cjs','electron/cetvia-usage-dashboard.cjs','electron/main.cjs','electron/preload.cjs']
for(const file of files)assert.deepEqual(asar.extractFile(app,file),fs.readFileSync(path.resolve(__dirname,'..',file)))
assert.equal(JSON.parse(asar.extractFile(app,'package.json')).version,'0.2.8')
assert.ok(!fs.existsSync(path.join(stage,'local')))
for(const name of ['tests','tools','verification-ui','verification-evidence'])assert.ok(!fs.existsSync(path.join(stage,name)))
;(async()=>{
  let account=null
  if(existing){const read=createDshBalanceReader({packageRoot:stage,getAccess:createDshBalanceAccess({local:path.join(existing,'local')})});const b=normalizeBalance(await read());assert.equal(b.status,'ready');account={status:b.status,wallets:b.wallets.length,bonusWallets:b.bonusWallets.length}}
  console.log(JSON.stringify({status:'passed',version:'0.2.8',sourceAsarMatches:files.length,privateDataExcluded:true,packagedRuntimeAccountReader:account}))
})().catch(()=>{console.error('Packaged dashboard audit failed; no account details logged.');process.exitCode=1})
