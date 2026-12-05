import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { starmapClusterPageHtml } from '../cetviabridge/starmap/starmap-cluster-page.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const option=name=>process.argv.find(value=>value.startsWith('--'+name+'='))?.slice(name.length+3);
const baselinePath=option('baseline');
const baselineHtml=baselinePath?(await import(pathToFileURL(path.resolve(baselinePath)).href)).starmapClusterPageHtml:null;
const installedPath=option('installed');
const installedHtml=installedPath?(await import(pathToFileURL(path.resolve(installedPath)).href)).starmapClusterPageHtml:null;
const renderers={current:starmapClusterPageHtml};
if(baselineHtml)renderers.baseline=baselineHtml;
if(installedHtml)renderers.installed=installedHtml;
const implementations=['baseline','installed','current'].filter(name=>renderers[name]&&(!process.argv.includes('--reference-only')||name!=='current'));
const paths={baseline:baselinePath,installed:installedPath,current:path.join(root,'cetviabridge/starmap/starmap-cluster-page.js')};
const sources=Object.fromEntries(await Promise.all(implementations.map(async name=>{
  const file=path.resolve(paths[name]);
  const content=await readFile(file);
  return [name,{path:file,bytes:content.length,sha256:createHash('sha256').update(content).digest('hex')}];
})));
const probeHover=process.argv.includes('--hover');
const probeCount=option('count');
const output=await mkdtemp(path.resolve(root,'../../outputs/Cetvia/starmap-visual-'));
const server=createServer((request,response)=>{
  const route=new URL(request.url,'http://127.0.0.1');
  if(route.pathname!=='/starmap/galaxy')return response.writeHead(404).end();
  const count=Number(route.searchParams.get('count')||56);
  const fixture={ok:true,stats:{memories:count},memories:Array.from({length:count},(_,index)=>({
    id:'synthetic-star-'+index,scope:['owner','friend','group','self'][index%4],
    subject:'演示星座 '+(index%96),content:'合成记忆 '+index+'\n\n这是只用于测试记忆星图的合成正文。',
    ts:Date.UTC(2026,10,30,12)-index*10000,importance:index%5,hits:index*3,
  }))};
  const render=renderers[route.searchParams.get('implementation')||'current'];
  const html=render().replace('<script>','<script>window.__STARMAP_PREVIEW='+JSON.stringify(fixture)+';</script><script>');
  response.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(html);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const profile=path.join(output,'profile');
await mkdir(profile);
const browser=spawn(path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),[
  '--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions',
  ...(process.argv.includes('--no-browser-sandbox')?['--no-sandbox']:[]),
  '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank',
],{windowsHide:true,stdio:'ignore',env:{...process.env,TEMP:profile,TMP:profile}});
let socket,call,run;
const errors=[],report={status:'failed',output,synthetic:true,viewport:[1440,900],sources,errors,runs:[]};
async function until(check,label,timeout=30000){
  const end=performance.now()+timeout;
  while(performance.now()<end){if(await check().catch(()=>false))return;await delay(30);}
  throw Error(label);
}
try{
  let port;
  await until(async()=>{port=Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);return port>0;},'Chrome startup');
  const pages=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await once(socket,'open');
  let next=0;const pending=new Map();
  socket.addEventListener('message',event=>{
    const message=JSON.parse(event.data);
    if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);
    if(message.method==='Fetch.requestPaused'){
      const {requestId,request}=message.params,allowed=request.url.startsWith(origin+'/')||request.url.startsWith('data:');
      void call(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId}:{requestId,errorReason:'BlockedByClient'}).catch(()=>{});
    }
    const item=pending.get(message.id);if(!item)return;pending.delete(message.id);
    message.error?item.reject(Error(message.error.message)):item.resolve(message.result);
  });
  call=(method,params={})=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
  run=async expression=>{const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});assert.equal(result.exceptionDetails,undefined,JSON.stringify(result.exceptionDetails));return result.result.value;};
  await call('Runtime.enable');await call('Page.enable');await call('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  const screenshot=async name=>writeFile(path.join(output,name+'.png'),Buffer.from((await call('Page.captureScreenshot',{format:'png'})).data,'base64'));
  async function measureHover(implementation,count){
    const target=await run(`(()=>{
      setAuto(false);
      const inside=sceneViewport();
      const edgesFor=id=>typeof edgesByNode!=='undefined'?edgesByNode.get(id)?.length:G.adj?.get(id)?.size;
      const item=G.projs.find(({n,p})=>p.x>inside.left+80&&p.x<inside.right-80&&p.y>inside.top+70&&p.y<inside.bottom-80
        &&document.elementFromPoint(p.x,p.y)===cv&&edgesFor(n.id)>1
        &&[-.7,0,.7].every(dx=>hitAt(p.x+dx,p.y)?.id===n.id));
      const {n,p}=item;
      return {id:n.id,x:p.x,y:p.y,neighbors:edgesFor(n.id)};
    })()`);
    const targetJson=JSON.stringify(target);
    await run(`(()=>{
      const oldDraw=draw,oldHit=hitAt,oldStroke=ctx.stroke,tip=$('tip');
      window.__hoverProbe={draws:[],hits:[],mutations:0,strokes:0,attributeMutations:0};
      new MutationObserver(records=>{
        for(const record of records){
          if(record.type==='childList')__hoverProbe.mutations++;
          else __hoverProbe.attributeMutations++;
        }
      }).observe(tip,{childList:true,subtree:true,attributes:true});
      hitAt=(...args)=>{
        const start=performance.now(),found=oldHit(...args);
        __hoverProbe.hits.push(performance.now()-start);
        return found;
      };
      ctx.stroke=function(...args){__hoverProbe.strokes++;return oldStroke.apply(this,args);};
      draw=dt=>{
        __hoverProbe.strokes=0;
        const start=performance.now(),result=oldDraw(dt);
        __hoverProbe.draws.push([start,performance.now()-start,__hoverProbe.strokes]);
        return result;
      };
      window.__probeMove=(target,dx=0)=>cv.dispatchEvent(new PointerEvent('pointermove',{
        bubbles:true,pointerType:'mouse',pointerId:1,clientX:target.x+dx,clientY:target.y,
      }));
    })()`);
    const samplePhase=async(moving)=>run(`(async()=>{
      const p=__hoverProbe;
      p.draws=[];p.hits=[];p.mutations=0;p.attributeMutations=0;
      const target=${targetJson},burstMs=[];
      let events=0,framesOnTarget=0,samples=0;
      const end=performance.now()+1250;
      const rafIntervals=[];
      let previous=null;
      for(;;){
        const timestamp=await new Promise(requestAnimationFrame);
        if(previous!==null)rafIntervals.push(timestamp-previous);
        previous=timestamp;
        if(performance.now()>=end)break;
        if(G.hover?.id===target.id)framesOnTarget++;
        samples++;
        if(${moving}){
          const start=performance.now();
          for(let index=0;index<8;index++){
            __probeMove(target,((events+index)%3-1)*.7);
          }
          burstMs.push(performance.now()-start);
          events+=8;
        }
      }
      const percentile=(values,quantile)=>{
        if(!values.length)return null;
        values.sort((a,b)=>a-b);
        return +values[Math.floor((values.length-1)*quantile)].toFixed(3);
      };
      const times=p.draws.slice(1).map((row,index)=>row[0]-p.draws[index][0]);
      const fps=p.draws.length>1?+((p.draws.length-1)*1000/(p.draws.at(-1)[0]-p.draws[0][0])).toFixed(2):null;
      return {fps,p95FrameMs:percentile(times,.95),p95RafMs:percentile(rafIntervals,.95),p95DrawMs:percentile(p.draws.map(row=>row[1]),.95),
        typicalStrokeCallsPerDraw:percentile(p.draws.map(row=>row[2]),.5),events,p95PointerBurstMs:percentile(burstMs,.95),hits:p.hits.length,
        p95HitMs:percentile(p.hits,.95),tooltipChildMutations:p.mutations,tooltipAttributeMutations:p.attributeMutations,
        framesOnTarget,samples,quality:G.quality};
    })()`);
    const idle=await samplePhase(false);
    await run('__probeMove('+targetJson+')');
    await until(()=>run(`G.hover?.id===${JSON.stringify(target.id)}&&!$('tip').hidden`),'hover target and tooltip');
    const stationary=await samplePhase(false);
    const moving=await samplePhase(true);
    assert.equal(stationary.framesOnTarget,stationary.samples);
    assert.equal(moving.framesOnTarget,moving.samples);
    if(implementation==='current'){
      assert.equal(moving.tooltipChildMutations,0,'same-star pointer movement must reuse tooltip content');
      assert.ok(moving.hits<=moving.samples+1,'same-frame pointer events should share a hit test');
    }
    if(count===3000)await screenshot('03-记忆星悬停-'+implementation);
    await run(`cv.dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse',pointerId:1}))`);
    await until(()=>run(`!G.hover&&$('tip').hidden`),'hover leave clears old tooltip');
    await call('Input.dispatchMouseEvent',{type:'mousePressed',x:target.x,y:target.y,button:'left',buttons:1,clickCount:1});
    await call('Input.dispatchMouseEvent',{type:'mouseReleased',x:target.x,y:target.y,button:'left',buttons:0,clickCount:1});
    await until(()=>run(`G.selected===${JSON.stringify(target.id)}&&!entry&&!$('panel').hidden`),'real click opens memory detail');
    const silkVisible=await run('!!silk');
    assert.equal(silkVisible,true,'focused memories retain their connection animation');
    assert.ok(await run(`$('panelContent').textContent.includes(G.byId.get(G.selected).content)`),'details contain the clicked memory');
    if(implementation==='current'&&count===3000){
      await delay(540);
      await screenshot('04-点击后全文');
    }
    const brightness=await run(`(()=>{
      G.suspended=true;pauseScene();G.quality='high';
      if(typeof starHighlights!=='undefined')starHighlights.clear();
      const original=G.projs,
        node=G.nodes.find(node=>node.importance===2&&node.softHalo!==false),
        point={x:300.5,y:400.5,s:1},
        sample={n:node,p:point,arrival:1};
      ctx.setTransform(1,0,0,1,0,0);
      G.zoom=1;
      const drawImage=ctx.drawImage,tracksSprite=typeof faintStarBands!=='undefined';
      let spriteAlpha=null,captureSprite=false;
      if(tracksSprite)ctx.drawImage=function(texture,x,y,w,h){
        if(captureSprite&&Math.abs(x+w/2-point.x)<.001&&Math.abs(y+h/2-point.y)<.001)spriteAlpha=ctx.globalAlpha;
        return drawImage.apply(this,arguments);
      };
      function render(time,points){
        G.sceneTime=time;G.projs=points;
        if(tracksSprite){
          arrivingStars.length=0;
          for(const band of starBands)band.length=0;
          for(const band of faintStarBands)band.length=0;
          for(const item of points){
            const n=item.n;
            if(n.softHalo)starBands[n.breathBand].push(item);
            else faintStarBands[n.colorIndex*BREATH_PERIODS.length+n.breathBand].push(item);
          }
        }
        spriteAlpha=null;captureSprite=points.length===1&&points[0]===sample;
        ctx.clearRect(0,0,W,H);drawMemoryStars(null,null);
        const pixels=ctx.getImageData(point.x-12.5,point.y-12.5,25,25).data;
        let halo=0,coverage=0,totalAlpha=0;
        for(let y=0;y<25;y++)for(let x=0;x<25;x++){
          const alpha=pixels[(y*25+x)*4+3],r2=(x-12)**2+(y-12)**2;
          totalAlpha+=alpha;
          if(r2>=4&&r2<=81)halo+=alpha;
          if(alpha>=16)coverage++;
        }
        return {core:pixels[(12*25+12)*4+3],halo,coverage,spriteAlpha,totalAlpha};
      }
      const solo=[sample],sampleSeconds=.125;
      // Repeated readback can switch Canvas2D raster backends. Warm that path
      // before comparing the small changes in a single halo.
      for(let index=0;index<12;index++)render(0,solo);
      const steps=Array.from({length:721},(_,index)=>render(index*sampleSeconds,solo));
      const range=key=>[Math.min(...steps.map(step=>step[key])),Math.max(...steps.map(step=>step[key]))];
      const maxStep=(frames,key)=>Math.max(...frames.slice(1).map((frame,index)=>Math.abs(frame[key]-frames[index][key])));
      // The pixel floor is measured above. For a very shallow sprite pulse,
      // measure the opacity sent to Canvas instead of quantized readback to
      // avoid aliasing the period when the raster backend changes.
      const [haloMin,haloMax]=range('halo');
      const values=steps.map(step=>step.spriteAlpha??step.halo);
      const floor=Math.min(...values),span=Math.max(...values)-floor;
      const rises=[];
      let armed=false;
      values.forEach((value,index)=>{
        if(value<=floor+span*.30)armed=true;
        if(armed&&value>floor+span*.53){rises.push(index*sampleSeconds);armed=false;}
      });
      const breaths=rises.slice(1).map((rise,index)=>+(rise-rises[index]).toFixed(2));
      const faint=G.nodes.find(node=>node.importance>=2&&node.softHalo===false);
      const faintFrames=faint?Array.from({length:100},(_,index)=>render(index*.8,[{n:faint,p:point,arrival:1}])):[];
      const faintCoreAlphaRange=faintFrames.length?[Math.min(...faintFrames.map(frame=>frame.core)),Math.max(...faintFrames.map(frame=>frame.core))]:null;
      const offscreen={x:W+25,y:H+25,s:1};
      const background=G.nodes.filter(distant=>distant!==node).map(n=>({n,p:offscreen,arrival:1}));
      const competitor=background.find(item=>item.n.importance>node.importance);
      const crowded=[sample,...background];
      const cellSize=Math.min(24,Math.max(6,Math.sqrt(crowded.length/2000)*6));
      const edge=p=>Math.floor((p+40)/cellSize)*cellSize-40;
      point.x=Math.ceil(edge(point.x))+.5;point.y=Math.ceil(edge(point.y))+.5;
      const isolatedCore=render(4,crowded).core;
      competitor.p={x:point.x+cellSize-2,y:point.y+cellSize-2,s:1};
      const crowdedCore=render(4,crowded).core;
      const atThreshold=[sample,competitor,...background.filter(item=>item!==competitor).slice(0,1998)];
      const thresholdBefore=render(4,atThreshold);
      const thresholdAfter=render(4,[...atThreshold,background.at(-1)]);
      // Hold the sampled star and animation clock still. Only move its neighbor
      // through the screen-cell boundary that previously switched the glow.
      const xBoundary=edge(point.x)+cellSize,yNeighbor=edge(point.y)+cellSize-1;
      const crossing=Array.from({length:17},(_,i)=>{
        competitor.p={x:xBoundary+(i-8)*.1,y:yNeighbor,s:1};
        return render(4,crowded);
      });
      const borderHalo=Math.max(...crossing.map(frame=>frame.halo));
      // Sweep one physical pixel in both directions with the breathing clock
      // held still. The integrated light should remain steady as the star moves.
      const small={n:{...node,starDiameter:10.375,softHalo:true,diffraction:false},p:{s:.8},arrival:1};
      const light=[];
      for(let y=0;y<8;y++)for(let x=0;x<8;x++){
        small.p.x=point.x+x/8;small.p.y=point.y+y/8;
        light.push(render(4,[small]).totalAlpha);
      }
      const subpixelLightVariation=(Math.max(...light)-Math.min(...light))/(light.reduce((a,b)=>a+b)/light.length);
      G.projs=original;ctx.drawImage=drawImage;
      return {coreAlphaRange:range('core'),haloAlphaSumRange:[haloMin,haloMax],pixelCoverageRange:range('coverage'),periodSeconds:breaths,faintCoreAlphaRange,subpixelLightVariation,
        maxBreathingHaloStepRatio:maxStep(steps,'halo')/Math.max(1,haloMax),
        denseWhenAloneCoreAlpha:isolatedCore,denseWithCompetitorCoreAlpha:crowdedCore,
        densityThresholdCrossing:{coreDifference:Math.abs(thresholdAfter.core-thresholdBefore.core),
          haloDifferenceRatio:Math.abs(thresholdAfter.halo-thresholdBefore.halo)/Math.max(1,thresholdAfter.halo,thresholdBefore.halo)},
        neighboringStarCrossing:{minCoreAlpha:Math.min(...crossing.map(frame=>frame.core)),maxCoreStep:maxStep(crossing,'core'),
          maxHaloStepRatio:maxStep(crossing,'halo')/Math.max(1,borderHalo)}};
    })()`);
    if(implementation==='current'){
      const [dimCore,brightCore]=brightness.coreAlphaRange;
      const [dimHalo,brightHalo]=brightness.haloAlphaSumRange;
      const crossing=brightness.neighboringStarCrossing;
      const threshold=brightness.densityThresholdCrossing;
      const context=JSON.stringify(brightness);
      // The existing core opacity spans .89–.96, or up to 18 alpha levels.
      assert.ok(dimCore>=160&&brightCore-dimCore<=18,'the centered star core stays bright and nearly steady: '+context);
      assert.ok(brightness.subpixelLightVariation<.05,'a compact moving star keeps its integrated light: '+context);
      if(brightness.faintCoreAlphaRange){
        const [dim,bright]=brightness.faintCoreAlphaRange;
        assert.ok(dim>=160&&bright-dim<=10,'faint stars stay visible through a full breath: '+context);
      }
      assert.ok(dimHalo>=brightHalo*.82&&dimHalo<brightHalo,'breathing only varies the halo gently: '+context);
      assert.ok(brightness.maxBreathingHaloStepRatio<=.04,'the breathing halo has no sudden jumps: '+context);
      assert.ok(brightness.periodSeconds.length>=2&&brightness.periodSeconds.every(period=>
        [13,17,19,23,29,31].some(configured=>Math.abs(configured-period)<=.25)),
        'the halo completes multiple slow breaths over the sampled interval: '+context);
      assert.ok(crossing.minCoreAlpha>=160&&crossing.maxCoreStep<=10&&crossing.maxHaloStepRatio<=.12,
        'a nearby star crossing the old density cell boundary must not switch the glow off or on: '+context);
      assert.ok(threshold.coreDifference<=10&&threshold.haloDifferenceRatio<=.12,
        'a distant star crossing the old visible budget must not switch the glow off or on: '+context);
    }
    return {implementation,records:count,target,hover:{idle,stationary,moving,tooltipCleared:true,detailOpened:true,silkVisible},brightness};
  }
  if(process.argv.includes('--clip')){
    await call('Page.navigate',{url:origin+'/starmap/galaxy?count=2780'});
    await until(()=>run('G.loaded && !G.bursting && G.projs.length>0'),'clip fixture');
    const selected=await run(`(() => { const view=sceneViewport();
      return G.projs.find(({p})=>p.x>view.left+120&&p.x<view.right-120&&p.y>view.top+80&&p.y<view.bottom-100).n.id;
    })()`);
    await run(`(()=>{G.suspended=true;pauseScene();window.__demoTime=performance.now();performance.now=()=>window.__demoTime;})()`);
    const clip=path.join(output,'星图动态预览.mp4');
    const ffmpeg=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-framerate','60','-vcodec','mjpeg','-i','pipe:0',
      '-c:v','h264_nvenc','-preset','p4','-cq','21','-pix_fmt','yuv420p','-movflags','+faststart',clip],
      {windowsHide:true,stdio:['pipe','ignore','pipe']});
    const encoded=once(ffmpeg,'close');
    let diagnostic='';ffmpeg.stderr.on('data',chunk=>diagnostic+=chunk);
    try{
      for(let frame=0;frame<342;frame++){
        await run('window.__demoTime+=1000/60;G.sceneTime+=1/60;G.labelTime+=1/60;if(G.autoRot)G.rotY+=.075/60;'+
          (frame===151?'selectNode('+JSON.stringify(selected)+');':'')+'draw(1/60)');
        const picture=await call('Page.captureScreenshot',{format:'jpeg',quality:88,optimizeForSpeed:true});
        if(!ffmpeg.stdin.write(Buffer.from(picture.data,'base64')))await once(ffmpeg.stdin,'drain');
      }
    }finally{ffmpeg.stdin.end();}
    const [exitCode]=await encoded;assert.equal(exitCode,0,diagnostic);
    report.clip={path:clip,durationSeconds:5.7,fps:60,method:'Offline frames at deterministic 1/60s, actual page rendering'};
  }
  for(const implementation of implementations)for(const count of probeCount?[Number(probeCount)]:[3000,12000]){
    await call('Page.navigate',{url:origin+'/starmap/galaxy?count='+count+'&implementation='+implementation});
    await until(()=>run('G.loaded && !G.bursting && G.projs.length>0'),'fixture');
    if(probeHover){
      if(implementation==='current'&&count===3000)await screenshot('01-深空星盘');
      report.runs.push(await measureHover(implementation,count));
      continue;
    }
    await run(`(()=>{const old=draw;window.__drawTimes=[];draw=dt=>{const before=performance.now();const r=old(dt);window.__drawTimes.push([before,performance.now()-before]);return r;};})()`);
    await delay(2100);
    const data=await run(`(()=>{const rows=window.__drawTimes;const ts=rows.slice(1).map((r,i)=>r[0]-rows[i][0]);
      const percentile=(xs,p)=>xs.sort((a,b)=>a-b)[Math.floor((xs.length-1)*p)];
      return {records:G.nodes.length,projected:G.projs.length,frames:rows.length,fps:+((rows.length-1)*1000/(rows.at(-1)[0]-rows[0][0])).toFixed(2),
      p95FrameMs:percentile(ts,.95),p95DrawMs:percentile(rows.map(r=>r[1]),.95)};})()`);
    assert.equal(data.records,count);
    report.runs.push({implementation,...data});
    if(implementation==='current'&&count===3000){
      await screenshot('01-星图全景');
      const sample=await run(`(()=>{const v=sceneViewport();return G.projs.find(({p})=>p.x>v.left+100&&p.x<v.right-100&&p.y>v.top+70&&p.y<v.bottom-80).n.id;})()`);
      await run('selectNode('+JSON.stringify(sample)+')');
      await until(()=>run('!entry && !!silk && !$("panel").hidden'),'detail animation');
      await screenshot('02-推镜与丝线');
      const drift=await run('$("sky").children[1].style.transform');
      const pulse=await run('$("sky").children[1].style.opacity');
      await delay(180);
      assert.notEqual(await run('$("sky").children[1].style.transform'),drift);
      assert.notEqual(await run('$("sky").children[1].style.opacity'),pulse);
      report.nebulaMovesWithoutAutoRotation=true;
      await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      await until(()=>run('reduced'),'reduce motion');await delay(80);
      const time=await run('G.sceneTime');await delay(140);assert.equal(await run('G.sceneTime'),time);
      await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
      await until(()=>run('G.sceneTime>'+time),'resume motion');
      report.reducedMotion=true;
    }
  }
  assert.deepEqual(errors,[]);
  report.status='passed';
}catch(error){report.failure=error.message;process.exitCode=1;}
finally{
  await writeFile(path.join(output,'verification.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
  if(socket?.readyState===1&&call)await Promise.race([call('Browser.close').catch(()=>{}),delay(1000)]);
  socket?.close();browser.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}

