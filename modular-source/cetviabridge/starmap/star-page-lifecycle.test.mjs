import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { starmapStarPageHtml } from './starmap-star-page.js';

test('the retained star chart stops animation and reads until its window and route are visible', async () => {
  const parent = {};
  const events = new Map();
  const requests = [];
  const intervals = new Map(), frames = new Map();
  let id = 0;
  const canvas = { addEventListener() {}, getContext: () => ({ setTransform() {} }) };
  const element = {};
  const document = { hidden: false, getElementById: name => name === 'sky' ? canvas : element,
    addEventListener: (name, fn) => events.set(name, fn) };
  const on = (name, fn) => events.set(name, fn);
  const context = { window: { parent, addEventListener: on }, document, addEventListener: on,
    location: { search: '' }, URLSearchParams, AbortController, devicePixelRatio: 1,
    setInterval(fn) { intervals.set(++id, fn); return id; }, clearInterval: key => intervals.delete(key),
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; }, cancelAnimationFrame: key => frames.delete(key),
    fetch(_url, {signal}) {
      return new Promise(resolve => requests.push({ signal, finish: () => resolve({ json: async () => ({ok: true}) }) }));
    } };
  vm.runInNewContext(starmapStarPageHtml().match(/<script>([\s\S]*?)<\/script>/)[1], context);
  const message = (action, source = parent) => events.get('message')({source, data: {type: 'cetvia:starmap', action}});
  const scheduled = () => [frames.size, intervals.size, requests.length];
  assert.deepEqual(scheduled(), [1, 1, 1]);
  message('pause', {});
  assert.deepEqual(scheduled(), [1, 1, 1]);
  message('pause');
  assert.deepEqual(scheduled(), [0, 0, 1]);
  assert.equal(requests[0].signal.aborted, true);
  document.hidden = true;
  message('resume');
  assert.deepEqual(scheduled(), [0, 0, 1]);
  document.hidden = false;
  events.get('visibilitychange')();
  message('resume');
  assert.deepEqual(scheduled(), [1, 1, 2]);
  requests[0].finish();
  requests[1].finish();
  await new Promise(resolve => setImmediate(resolve));
  message('pause');
  message('resume');
  assert.deepEqual(scheduled(), [1, 1, 2]);
  message('refresh');
  message('refresh');
  assert.deepEqual(scheduled(), [1, 1, 3]);
});

test('the star chart caps frames, keeps the same rotation speed and reuses glow textures', () => {
  for (const rate of [30, 60, 120, 144]) {
    const frames = new Map(), events = new Map();
    let id = 0, paints = 0, gradients = 0, saved = JSON.stringify({ quality:'high', lines:'off' });
    const noop = () => {};
    const surface = { setTransform:noop, beginPath:noop, ellipse:noop, stroke:noop, setLineDash:noop,
      arc:noop, fill:noop, fillRect:noop, clearRect:() => paints++, drawImage:noop,
      createRadialGradient:() => { gradients++; return { addColorStop:noop }; } };
    const canvas = { style:{}, getContext:() => surface, addEventListener:(name, cb) => events.set('canvas:'+name, cb) };
    const control = {}, sub = {}, close = {}, tip = {style:{}}, body = {}, heading = {}, meta = {};
    const panel = {inert:true, attributes:{}, setAttribute(name,value) { this.attributes[name]=value; },
      querySelector:name => ({'.body':body,'h2':heading,'.meta':meta})[name]};
    const listen = (name, cb) => events.set(name, cb);
    const motion = { matches:false, addEventListener(name, cb) { events.set('motion:' + name, cb); } };
    const context = { window:{ innerWidth:1280, innerHeight:720, matchMedia:() => motion, addEventListener:listen },
      document:{ hidden:false, addEventListener:listen, createElement:() => canvas,
        getElementById:name => ({sky:canvas,frameRate:control,tip,panel,panelClose:close})[name] || sub },
      localStorage:{ getItem:() => saved, setItem:(_key, val) => { saved = val; } }, URLSearchParams,
      location:{search:''}, AbortController, devicePixelRatio:1, fetch:() => new Promise(noop),
      setInterval:() => 1, clearInterval:noop, addEventListener:listen,
      requestAnimationFrame(fn) { frames.set(++id, fn); return id; }, cancelAnimationFrame:key => frames.delete(key) };
    vm.runInNewContext(starmapStarPageHtml().match(/<script>([\s\S]*?)<\/script>/)[1], context);
    context.layout({ memories:Array.from({length:128}, (_,i) => ({content:'星'+i, scope:i%2?'owner':'friend'})) });
    assert.equal(control.value, 'auto');
    control.value = String(rate);
    control.onchange();
    assert.deepEqual(JSON.parse(saved), { quality:'high', lines:'off', frameRate:String(rate) });
    function tick(t) {
      const callbacks = Array.from(frames.values());
      frames.clear();
      assert.equal(callbacks.length, 1);
      callbacks[0](t);
    }
    for (let i = 0; i <= 560; i++) tick(i * 1000 / 280);
    assert.equal(paints, 1 + rate * 2);
    assert.ok(Math.abs(context.view.rot - 0.072) < 0.00001);
    assert.equal(gradients, 4, 'two central colors and two memory colors are cached');
    const click = n => events.get('canvas:click')({clientX:n._x,clientY:n._y});
    const first = context.nodes[0], second = context.nodes[1];
    click(first);
    assert.equal(context.selected,0);
    assert.equal(panel.inert,false);
    assert.equal(panel.attributes['aria-hidden'],'false');
    for(let i=1;i<=Math.floor(rate/10);i++) tick(2000+i*1000/rate);
    const rising = context.outlineLevels.get(0);
    assert.ok(rising > .7 && rising < .85);
    close.onclick();
    assert.equal(panel.inert,true);
    assert.equal(panel.attributes['aria-hidden'],'true');
    assert.equal(context.selected,null);
    assert.equal(context.outlineLevels.get(0),rising);
    tick(2140);
    const falling = context.outlineLevels.get(0);
    assert.ok(falling > 0 && falling < rising);
    click(first);
    assert.equal(context.outlineLevels.get(0),falling);
    tick(2180);
    assert.ok(context.outlineLevels.get(0) > falling);
    click(second);
    assert.equal(body.textContent,second.m.content);
    context.layout({memories:[second.m,first.m]});
    assert.equal(context.selected,0);
    assert.equal(body.textContent,second.m.content);
    context.layout({memories:[first.m]});
    assert.equal(panel.inert,true);
    assert.equal(context.selected,null);
    for(let i=0;i<rate;i++) tick(2200+i*1000/rate);
    assert.equal(context.outlineLevels.size,0);
    const beforeSleep = context.view.rot;
    context.document.hidden = true;
    events.get('visibilitychange')();
    assert.equal(frames.size, 0);
    context.document.hidden = false;
    events.get('visibilitychange')();
    tick(62000);
    assert.equal(context.view.rot,beforeSleep);
    motion.matches = true;
    events.get('motion:change')();
    tick(62010);
    assert.equal(frames.size, 0);
    if (rate === 144) {
      const memories = Array.from({length:3000}, (_,i) => ({id:i, content:'星群'+i,
        scope:['owner','friend','group','self'][i%4], depth:i%4, hits:i%6, importance:1+i%4}));
      context.layout({memories});
      context.draw(0);
      assert.equal(context.nodes.length, memories.length);
      assert.ok(context.nodes.every(n=>Number.isFinite(n._x) && Number.isFinite(n._y)));
      assert.equal(context.nodes.reduce((sum,n)=>sum+n.overlap,0), memories.length);
      assert.ok(context.nodes.filter(n=>n.overlap).length < 600);
      const reference = context.nodes.map(n=>n.overlap);
      context.view.rot += 1;
      context.draw(100);
      assert.deepEqual(context.nodes.map(n=>n.overlap), reference);
      const hidden = context.nodes.findIndex(n=>n.overlap===0);
      const target = context.nodes[hidden];
      events.get('canvas:mousemove')({clientX:target._x,clientY:target._y});
      assert.equal(context.hover,hidden);
      assert.equal(tip.textContent,target.m.content);
      click(target);
      assert.equal(context.selected,hidden);
      assert.equal(body.textContent,target.m.content);
      const arcs=[];
      surface.arc=(x,y,radius)=>arcs.push([x,y,radius]);
      context.draw(110);
      assert.deepEqual(arcs.at(-1),[target._x,target._y,target.size+6]);
      events.get('canvas:click')({clientX:1,clientY:1});
      context.draw(115);
      assert.equal(context.outlineLevels.size,0,'reduced-motion clears focus immediately');
      context.view.zoom *= 2;
      context.draw(120);
      assert.ok(context.nodes.filter(n=>n.overlap).length > reference.filter(Boolean).length);
    }
  }
});
