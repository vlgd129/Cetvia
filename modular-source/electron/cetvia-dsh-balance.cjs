const { randomUUID, createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')

function plainJson(file, max = 65536) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max || path.relative(file,fs.realpathSync.native(file))) throw Error('INVALID')
  return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))
}
function createDshBalanceAccess({ local, fallbackConfigFile, dshHome = process.env.DSH_HOME || path.join(os.homedir(),'.dsh') } = {}) {
  return async () => {
    const settings = plainJson(path.join(local,'cetvia-config.json'))
    if (settings.mode !== 'existing-bridge') return { credentialFile:path.join(local,'dsh-home','.credentials.yaml') }
    const file = settings.existingBridge?.bridgeConfig ?? fallbackConfigFile
    if (typeof file !== 'string' || !path.isAbsolute(file) || path.basename(file).toLowerCase() !== 'config.json') return null
    const dsh = plainJson(file,1024*1024).dsh
    const origin = typeof dsh?.baseUrl === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.test(dsh.baseUrl) ? new URL(dsh.baseUrl).origin : ''
    const launchToken = dsh?.authToken ?? dsh?.launchToken
    if (!origin) return null
    const home = typeof dsh.home === 'string' && path.isAbsolute(dsh.home) ? dsh.home : dshHome
    return { origin, launchToken:typeof launchToken==='string'&&/^[\w-]{16,1024}$/.test(launchToken)?launchToken:undefined,
      credentialFile:path.join(home,'.credentials.yaml') }
  }
}

/** Uses only the configured launch token's normal login exchange; never reads signing secrets. */
function createDshBalanceReader({ getAccess, packageRoot, parseYaml, fetchImpl=fetch, now=Date.now }={}) {
  let cachedCookie = null
  function yaml(text) {
    if(parseYaml) return parseYaml(text)
    let yamlModule
    if(packageRoot && fs.existsSync(path.join(packageRoot,'runtime/dsh-layer.json'))) {
      const layer=plainJson(path.join(packageRoot,'runtime/dsh-layer.json'))
      if(!/^[a-f0-9]{64}$/.test(layer.sha256??''))throw Error('RUNTIME_INVALID')
      yamlModule=createRequire(path.join(packageRoot,'runtime','dsh-runtime-'+layer.sha256.slice(0,16),'package.json'))('js-yaml')
    } else yamlModule=require('js-yaml')
    return yamlModule.load(text,{schema:yamlModule.JSON_SCHEMA})
  }
  async function accountGrantBalance(file) {
    if(typeof file!=='string'||!path.isAbsolute(file)||path.basename(file)!=='.credentials.yaml')throw Error('DSH_ACCESS_UNAVAILABLE')
    let stat
    try{stat=fs.lstatSync(file)}catch(error){if(error.code==='ENOENT')return {status:'signed-out'};throw error}
    if(!stat.isFile()||stat.nlink!==1||stat.size>1024*1024||path.relative(file,fs.realpathSync.native(file)))throw Error('DSH_ACCESS_UNAVAILABLE')
    const record=yaml(fs.readFileSync(file,'utf8'))?.records?.['deepseek-account-platform/default']
    if(!record)return {status:'signed-out'}
    const grant=record.payload
    if(record.kind!=='grant'||grant?.version!==1||grant.issuer!=='https://platform.deepseek.com'||
        typeof grant.token!=='string'||! /^[\x21-\x7e]{1,8192}$/.test(grant.token))throw Error('DSH_ACCESS_UNAVAILABLE')
    const response=await fetchImpl('https://platform.deepseek.com/api/v0/users/get_user_summary',{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'x-dsh-auth-token':grant.token,
        'x-client-platform':'desktop-win','x-client-version':'0.2.9','x-client-locale':'zh_CN',
        'x-client-bundle-id':'','x-client-timezone-offset':String(-new Date().getTimezoneOffset()*60)}})
    if(!response.ok){await response.body?.cancel().catch(()=>{});throw Error(response.status===401?'DSH_LOGIN_EXPIRED':'DSH_BALANCE_FAILED')}
    const reader=response.body.getReader(),chunks=[];let size=0
    try {for(;;){const row=await reader.read();if(row.done)break;size+=row.value.byteLength;if(size>65536)throw Error('DSH_RESPONSE_INVALID');chunks.push(Buffer.from(row.value))}}
    finally{await reader.cancel().catch(()=>{})}
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(body.code===40003)throw Error('DSH_LOGIN_EXPIRED')
    if(body.code!==0||body.data?.biz_code!==0)throw Error('DSH_BALANCE_FAILED')
    const payload=body.data.biz_data
    if(!Array.isArray(payload?.normal_wallets)||!Array.isArray(payload?.bonus_wallets))throw Error('DSH_RESPONSE_INVALID')
    return {status:'ready',value:payload.normal_wallets,bonusWallets:payload.bonus_wallets}
  }
  return async () => {
    const access=await getAccess()
    if(!access?.launchToken && access?.credentialFile)return accountGrantBalance(access.credentialFile)
    if (!access?.origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(access.origin) ||
        typeof access.launchToken!=='string' || !/^[\w-]{16,1024}$/.test(access.launchToken)) throw Error('DSH_ACCESS_UNAVAILABLE')
    const identity=access.origin+'\n'+access.launchToken
    if(!cachedCookie || cachedCookie.identity!==identity || now()-cachedCookie.at>15*60000) {
      const url=new URL('/',access.origin);url.searchParams.set('token',access.launchToken)
      const response=await fetchImpl(url,{redirect:'manual',signal:AbortSignal.timeout(8000)})
      const name='dsh-auth-'+createHash('sha256').update(new URL(access.origin).host).digest('base64url')
      const cookies=response.headers.getSetCookie().map(c=>c.split(';',1)[0]).filter(c=>c.startsWith(name+'=')&&c.length<4096&&/^[\w.~-]+$/.test(c.slice(name.length+1)))
      const location=response.headers.get('location')
      await response.body?.cancel().catch(()=>{})
      if(response.status<200||response.status>=400||cookies.length!==1 || location && new URL(location,access.origin).origin!==access.origin) throw Error('DSH_LOGIN_EXPIRED')
      cachedCookie={identity,cookie:cookies[0],at:now()}
    }
    const rpcId=randomUUID(),method='account/getBalance'
    const response=await fetchImpl(access.origin+'/api/'+method,{method:'POST',redirect:'error',signal:AbortSignal.timeout(35000),
      headers:{cookie:cachedCookie.cookie,origin:access.origin,'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',rpcId,method,payload:{args:{client:{version:'0.2.9',locale:'zh-CN',timezoneOffsetSeconds:-new Date().getTimezoneOffset()*60}}}})})
    if(!response.ok){cachedCookie=null;await response.body?.cancel().catch(()=>{});throw Error('DSH_BALANCE_FAILED')}
    const reader=response.body.getReader();const chunks=[];let length=0
    try {for(;;){const row=await reader.read();if(row.done)break;length+=row.value.byteLength;if(length>65536)throw Error('DSH_RESPONSE_INVALID');chunks.push(Buffer.from(row.value))}}
    finally {await reader.cancel().catch(()=>{})}
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(body.type!=='server-response'||body.rpcId!==rpcId||body.result?.ok!==true)throw Error('DSH_BALANCE_FAILED')
    return body.result.value===null?{status:'signed-out'}:body.result.value
  }
}
module.exports={createDshBalanceReader,createDshBalanceAccess}
