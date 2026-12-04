const test=require('node:test')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const {createDshBalanceReader}=require('../electron/cetvia-dsh-balance.cjs')
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const origin='http://127.0.0.1:49585', launchToken='fixture-launch-token-not-secret'
const name='dsh-auth-'+createHash('sha256').update(new URL(origin).host).digest('base64url')
test('reads only getBalance through a legitimate launch-token cookie exchange and caches the cookie',async()=>{
  const calls=[]
  const read=createDshBalanceReader({getAccess:async()=>({origin,launchToken}),fetchImpl:async(url,options)=>{
    calls.push([String(url),options])
    if(options.method!=='POST')return new Response(null,{status:303,headers:{location:'/', 'set-cookie':name+'=fixture.valid.cookie123456; HttpOnly'}})
    const body=JSON.parse(options.body)
    assert.equal(body.method,'account/getBalance');assert.equal(body.payload.args.client.locale,'zh-CN')
    assert.equal(options.headers.cookie,name+'=fixture.valid.cookie123456')
    return Response.json({type:'server-response',rpcId:body.rpcId,result:{ok:true,value:{status:'ready',value:[{currency:'CNY',balance:'9.0000001'}],bonusWallets:[]}}})
  }})
  assert.equal((await read()).value[0].balance,'9.0000001');await read();assert.equal(calls.length,3)
  assert.ok(calls.every(([url])=>url.startsWith(origin)))
})
test('rejects expired launch tokens and redirects to other origins; never invents a cookie',async()=>{
  for(const response of [()=>Response.json({}, {status:401}),()=>new Response(null,{status:303,headers:{location:'https://example.invalid/','set-cookie':name+'=fixture.valid.cookie123456'}})]){
    let calls=0
    const read=createDshBalanceReader({getAccess:async()=>({origin,launchToken}),fetchImpl:async()=>{calls++;return response()}})
    await assert.rejects(read());assert.equal(calls,1)
  }
})
test('signed out account remains signed out and does not become a zero balance',async()=>{
  const read=createDshBalanceReader({getAccess:async()=>({origin,launchToken}),fetchImpl:async(url,options)=>{
    if(options.method!=='POST')return new Response(null,{status:303,headers:{location:'/', 'set-cookie':name+'=fixture.valid.cookie123456'}})
    const body=JSON.parse(options.body)
    return Response.json({type:'server-response',rpcId:body.rpcId,result:{ok:true,value:null}})
  }})
  assert.deepEqual(await read(),{status:'signed-out'})
})
test('reads only the account grant and sends it solely to its fixed official balance endpoint',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cetvia-balance-'));const file=path.join(root,'.credentials.yaml')
  const contents=JSON.stringify({records:{'deepseek-account-platform/default':{kind:'grant',payload:{version:1,issuer:'https://platform.deepseek.com',token:'fixture-account-grant'}},'client-connection/browser-session':{kind:'grant',payload:{secret:'do-not-use'}}}})
  await fs.writeFile(file,contents)
  const calls=[]
  try{
    const read=createDshBalanceReader({getAccess:async()=>({credentialFile:file}),parseYaml:JSON.parse,fetchImpl:async(url,options)=>{
      calls.push(url);assert.equal(url,'https://platform.deepseek.com/api/v0/users/get_user_summary');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.headers['x-dsh-auth-token'],'fixture-account-grant')
      assert.doesNotMatch(JSON.stringify(options),/do-not-use/)
      return Response.json({code:0,data:{biz_code:0,biz_data:{normal_wallets:[{currency:'CNY',balance:'1.2'}],bonus_wallets:[]}}})
    }})
    assert.equal((await read()).value[0].balance,'1.2');assert.equal(calls.length,1);assert.equal(await fs.readFile(file,'utf8'),contents)
  }finally{await fs.rm(root,{recursive:true,force:true})}
})
test('refuses a grant with a different issuer without sending it anywhere',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cetvia-balance-'));const file=path.join(root,'.credentials.yaml')
  try{
    await fs.writeFile(file,JSON.stringify({records:{'deepseek-account-platform/default':{kind:'grant',payload:{version:1,issuer:'https://example.invalid',token:'secret'}}}}))
    const read=createDshBalanceReader({getAccess:async()=>({credentialFile:file}),parseYaml:JSON.parse,fetchImpl:async()=>assert.fail('No request allowed')})
    await assert.rejects(read(),/DSH_ACCESS_UNAVAILABLE/)
  }finally{await fs.rm(root,{recursive:true,force:true})}
})
