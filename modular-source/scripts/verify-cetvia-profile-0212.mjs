import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const script = fileURLToPath(import.meta.url);
const sourceRoot = path.resolve(path.dirname(script), '..');
const require = createRequire(import.meta.url);
const type = { '.html':'text/html;charset=utf-8', '.js':'text/javascript;charset=utf-8', '.css':'text/css;charset=utf-8', '.png':'image/png', '.ico':'image/x-icon', '.svg':'image/svg+xml', '.webp':'image/webp' };

// The ordinary Node entry point starts an isolated Electron process only for
// its real nativeImage decoder. It never loads Cetvia's main process or DSH.
if (!process.versions.electron) {
  const output = process.argv[2] ? path.resolve(process.argv[2]) : await mkdtemp(path.join(sourceRoot, '..', '..', 'temp', 'profile-0212-'));
  await mkdir(output, { recursive:true });
  const bootstrap = path.join(output, 'profile-electron-runner.cjs');
  await writeFile(bootstrap, `const {app,nativeImage}=require('electron');const path=require('node:path');const fs=require('node:fs');const root=${JSON.stringify(output)};for(const key of ['userData','sessionData','logs','crashDumps','temp']){const dir=path.join(root,'electron',key);fs.mkdirSync(dir,{recursive:true});app.setPath(key,dir)}app.whenReady().then(()=>import(${JSON.stringify(pathToFileURL(script).href)}).then(m=>m.run({app,nativeImage,output:root}))).then(()=>app.exit(0),e=>{console.error(e.stack);app.exit(1)});\n`);
  const electron = path.join(sourceRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  const electronEnv={...process.env,TEMP:output,TMP:output};delete electronEnv.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [bootstrap, '--no-sandbox'], {windowsHide:true,stdio:'inherit',env:electronEnv});
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;
}

export async function run({ app, nativeImage, output }) {
  const { createCetviaProfile } = require(path.join(sourceRoot, 'electron', 'cetvia-profile.cjs'));
  const local = path.join(output, 'local');
  await mkdir(local, {recursive:true});
  function avatar(rgb) {
    const size=128,bitmap=Buffer.alloc(size*size*4);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++) {
      const dx=x-64,dy=y-64,r=Math.hypot(dx,dy),angle=Math.atan2(dy,dx);
      const white=r>29&&r<39&&(angle<-.7||angle>.7);
      const at=(y*size+x)*4;bitmap[at]=white?247:rgb[2];bitmap[at+1]=white?252:rgb[1];bitmap[at+2]=white?255:rgb[0];bitmap[at+3]=255;
    }
    return nativeImage.createFromBitmap(bitmap,{width:size,height:size}).toPNG();
  }
  const blue=avatar([28,87,132]),gold=avatar([174,117,42]);
  const blueFile=path.join(output,'avatar-blue.png'),goldFile=path.join(output,'avatar-gold.png');
  await writeFile(blueFile,blue);await writeFile(goldFile,gold);
  let selected=goldFile;const backend=createCetviaProfile({local,packageRoot:sourceRoot,nativeImage,selectAvatar:async()=>selected});
  const defaults=await backend.read();
  assert.deepEqual(defaults.profile,{name:'',subtitle:'',birthday:'',avatar:''});assert.equal(defaults.displayName,'伙伴');
  const generated=JSON.parse(await readFile(path.join(local,'cetvia-profile.json'),'utf8'));
  assert.deepEqual(generated,defaults.profile);
  await backend.save({name:'澄',subtitle:'海风与星光',birthday:'06-18',avatarDataUrl:'data:image/png;base64,'+blue.toString('base64')});
  const calls={read:0,save:0,pick:0};const requests=[],exceptions=[],blocked=[];
  const server=createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,'http://127.0.0.1');
      if(url.pathname.startsWith('/__profile/')) {
        let value;
        if(url.pathname==='/__profile/read'){calls.read++;value=await backend.read();}
        else if(url.pathname==='/__profile/pick'){calls.pick++;value=await backend.pick();}
        else if(url.pathname==='/__profile/save'){
          calls.save++;const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>3*1024*1024)throw Error('request too large');chunks.push(c);}
          value=await backend.save(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        }else throw Error('not found');
        res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return;
      }
      const relative=decodeURIComponent(url.pathname==='/'?'index.html':url.pathname.slice(1));
      if(relative.includes('..')||relative.includes('\\'))throw Error('bad path');
      const file=path.join(sourceRoot,'dist',relative);const body=await readFile(file);
      res.writeHead(200,{'content-type':type[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});res.end(body);
    }catch(error){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({ok:false,error:error.message}));}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
  const preload=`(()=>{const listeners=new Set();const call=async(route,body)=>{const r=await fetch('/__profile/'+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});const data=await r.json();if(!r.ok)throw Error(data.error||'request failed');return data};window.cetvia={profileRead:()=>call('read'),profileSave:async input=>{const result=await call('save',input);for(const listener of listeners)listener(result);return result},profilePickAvatar:()=>call('pick'),onProfileChanged:f=>{listeners.add(f);return()=>listeners.delete(f)}};})();`;
  const { BrowserWindow }=require('electron');
  const browser=new BrowserWindow({show:true,focusable:false,skipTaskbar:true,width:1600,height:1000,useContentSize:true,title:'Cetvia 0.2.12 · 隔离个性化验收',webPreferences:{nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  await browser.loadURL('about:blank');
  browser.webContents.debugger.attach('1.3');
  let call=(method,params={})=>browser.webContents.debugger.sendCommand(method,params),evalJs;
  async function until(fn,label,ms=30000){const end=Date.now()+ms;while(Date.now()<end){if(await fn().catch(()=>false))return;await delay(40)}throw Error('timed out: '+label)}
  async function screenshot(name){const file=path.join(output,name);await writeFile(file,Buffer.from((await call('Page.captureScreenshot',{format:'png'})).data,'base64'));return file;}
  try {
    browser.webContents.debugger.on('message',(_event,method,params)=>{
      if(method==='Runtime.exceptionThrown')exceptions.push(params.exceptionDetails.exception?.description||params.exceptionDetails.text);
      if(method==='Fetch.requestPaused'){const p=params;requests.push(p.request.url);const allowed=p.request.url.startsWith(origin+'/')||p.request.url.startsWith('data:');if(!allowed)blocked.push(p.request.url);void call(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId:p.requestId}:{requestId:p.requestId,errorReason:'BlockedByClient'}).catch(()=>{});}
    });
    evalJs=async expression=>{const value=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(value.exceptionDetails)throw Error(JSON.stringify(value.exceptionDetails));return value.result.value};
    await call('Page.enable');await call('Runtime.enable');await call('Fetch.enable',{patterns:[{urlPattern:'*'}]});await call('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});await call('Page.addScriptToEvaluateOnNewDocument',{source:preload});
    await call('Page.navigate',{url:origin+'/#/about'});
    await until(()=>evalJs(`document.querySelector('[data-testid="profile-hero"]')?.textContent.includes('澄')&&document.querySelector('[data-testid="profile-birthday"]')?.textContent.includes('6 月 18 日')&&document.querySelector('.profile-hero-avatar img')?.complete`),'before profile');
    await delay(400);const beforeImage=await evalJs(`document.querySelector('.profile-hero-avatar img').src`);const before=await screenshot('profile-before.png');
    await evalJs(`location.hash='#/personalization'`);await until(()=>evalJs(`document.querySelector('[data-testid=profile-name]')?.value==='澄'`),'settings route');
    await evalJs(`(()=>{for(const [id,value]of [['profile-name','星屿'],['profile-subtitle','把日常收藏成星海'],['profile-birthday','2025-12-06']]){const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}))}document.querySelector('[data-testid=profile-pick-avatar]').click()})()`);
    await until(()=>evalJs(`document.querySelector('.avatar-preview img')?.src!=='${beforeImage}'&&document.querySelector('.avatar-preview img')?.complete`),'uploaded preview');
    await evalJs(`document.querySelector('[data-testid=profile-save]').click()`);
    await until(()=>evalJs(`document.querySelector('.personalization .notice')?.textContent.includes('已保存')`),'actual save');
    const settings=await screenshot('personalization.png');
    const saved=JSON.parse(await readFile(path.join(local,'cetvia-profile.json'),'utf8'));
    assert.deepEqual(saved,{name:'星屿',subtitle:'把日常收藏成星海',birthday:'2025-12-06',avatar:'brand/avatar.png'});
    assert.equal(calls.save,1);assert.equal(calls.pick,1);
    const savedAvatar=await readFile(path.join(local,'brand','avatar.png'));assert.notEqual(createHash('sha256').update(savedAvatar).digest('hex'),createHash('sha256').update(blue).digest('hex'));
    await evalJs(`location.hash='#/about'`);
    await until(()=>evalJs(`document.querySelector('[data-testid="profile-hero"]')?.textContent.includes('星屿')&&document.querySelector('[data-testid="profile-birthday"]')?.textContent.includes('12 月 6 日')&&document.querySelector('.profile-hero-avatar img')?.src!=='${beforeImage}'`),'after profile');
    const after=await screenshot('profile-after.png');const afterImage=await evalJs(`document.querySelector('.profile-hero-avatar img').src`);assert.notEqual(afterImage,beforeImage);
    // Clear through the real form and confirm optional identity fields disappear.
    await evalJs(`location.hash='#/personalization'`);await until(()=>evalJs(`!!document.querySelector('[data-testid=profile-save]')`),'clear route');
    await evalJs(`(()=>{for(const id of ['profile-name','profile-subtitle','profile-birthday']){const input=document.getElementById(id);input.value='';input.dispatchEvent(new Event('input',{bubbles:true}))}document.querySelector('.avatar-actions button:last-child').click();document.querySelector('[data-testid=profile-save]').click()})()`);
    await until(()=>evalJs(`document.querySelector('.personalization .notice')?.textContent.includes('已保存')`),'cleared save');
    const cleared=JSON.parse(await readFile(path.join(local,'cetvia-profile.json'),'utf8'));assert.equal(cleared.name,'');assert.equal(cleared.birthday,'');assert.equal(cleared.avatar,'');await evalJs(`location.hash='#/about'`);
    await until(()=>evalJs(`document.querySelector('[data-testid="profile-hero"]')?.textContent.includes('伙伴')&&!document.querySelector('[data-testid="profile-birthday"]')`),'empty fallback');
    const empty=await screenshot('profile-empty.png');
    // A separate process repeatedly opens the profile while saves atomically
    // replace it: this exercises Windows sharing contention and bounded retry.
    const readerFile=path.join(output,'profile-contention-reader.cjs');
    await writeFile(readerFile,`const fs=require('node:fs');const file=${JSON.stringify(path.join(local,'cetvia-profile.json'))};const end=Date.now()+1400;let reads=0;console.log('READY');while(Date.now()<end){try{JSON.parse(fs.readFileSync(file,'utf8'));reads++}catch(e){if(!['ENOENT','EPERM','EBUSY','EACCES'].includes(e.code))throw e}}console.log(JSON.stringify({reads}));`);
    const reader=spawn(process.env.CETVIA_TEST_NODE || 'node',[readerFile],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,TEMP:output,TMP:output}});let readerOutput='',readerError='';let ready;const readerReady=new Promise(resolve=>ready=resolve);reader.stdout.on('data',s=>{readerOutput+=s;if(readerOutput.includes('READY'))ready()});reader.stderr.on('data',s=>readerError+=s);const readerClosed=once(reader,'close');
    await readerReady;
    for(let i=0;i<20;i++){await backend.save({name:i%2?'压力合成A':'压力合成B',subtitle:'仅限隔离验收',birthday:''});await delay(5);}
    const [readerCode]=await readerClosed;assert.equal(readerCode,0,readerError);const stressReads=JSON.parse(readerOutput.trim().split('\n').at(-1)).reads;assert.ok(stressReads>0);await backend.save({name:'',subtitle:'',birthday:'',avatarDataUrl:null});
    const report={status:'passed',version:'0.2.12',backend:'createCetviaProfile real nativeImage decoder and real filesystem writes',directory:output,local,screenshots:{before,after,settings,empty},calls,savedProfile:saved,avatarChanged:true,emptyNameFallback:true,emptyBirthdayHidden:true,windowsReadWriteContention:{passed:true,saves:20,reads:stressReads,readerExitCode:readerCode},errors:exceptions,externalRequests:blocked,productionReads:0,productionWrites:0,productionRestarts:0};
    assert.equal(exceptions.length,0);assert.equal(blocked.length,0);await writeFile(path.join(output,'profile-ui-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
  }catch(error){if(call)await screenshot('profile-failure.png').catch(()=>{});throw error;}
  finally{browser.destroy();server.closeAllConnections();await new Promise(r=>server.close(r));}
}
