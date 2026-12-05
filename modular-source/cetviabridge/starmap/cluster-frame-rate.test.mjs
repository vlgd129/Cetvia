import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { starmapClusterPageHtml } from './starmap-cluster-page.js';

const html = starmapClusterPageHtml();
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const key = 'whale.starmap.view.v2';

function openChart({ storage = new Map(), reduced = false, pathname = '/starmap/galaxy' } = {}) {
  const elements = new Map(), events = new Map(), frames = new Map();
  const draws = [];
  let frameId = 0, now = 0;
  function makeElement(id) {
    const classes = new Set(), attributes = new Map();
    return {
      value: id === 'frameRate' ? 'auto' : '', hidden: ['panel','rail','help'].includes(id),
      dataset: {}, style: { setProperty() {} }, children: [],
      get offsetTop() { return Number.parseFloat(this.style.top) || 0; },
      get offsetLeft() { return Number.parseFloat(this.style.left) || 0; },
      get offsetWidth() { return Number.parseFloat(this.style.width) || 370; },
      offsetHeight: 380,
      getBoundingClientRect() {
        if (id === '.tools') return { bottom: 150, width: 550 };
        if (id === '.controls') return { top: 735, width: 500 };
        return { top: this.offsetTop, left: this.offsetLeft, width: this.offsetWidth, height: this.offsetHeight };
      },
      getAttribute: name => attributes.get(name), setAttribute: (name, value) => attributes.set(name, value),
      toggleAttribute(name, force) { if (force) attributes.set(name, ''); else attributes.delete(name); },
      classList: { contains: name => classes.has(name), add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        toggle(name, active) { if (active) classes.add(name); else classes.delete(name); } },
      replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); },
      querySelector: selector => element(id + ' ' + selector),
      addEventListener: (name, fn) => events.set(id + ':' + name, fn), getContext: () => ({ setTransform() {} }),
    };
  }
  function element(id) {
    if (id === 'workshopWallpaper') return null;
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  }
  const document = { hidden: false, body: element('body'), createElement: makeElement,
    getElementById: element, querySelector: element, querySelectorAll: () => [],
    addEventListener: (name, fn) => events.set(name, fn) };
  const context = vm.createContext({
    window: { parent: {}, matchMedia: () => ({ matches: reduced, addEventListener() {} }) },
    document, location: { search: '', pathname }, URLSearchParams, AbortController,
    innerWidth: 1280, innerHeight: 800, performance: { now: () => now }, addEventListener: (name, fn) => events.set(name, fn),
    setInterval() {}, setTimeout() {}, clearTimeout() {}, fetch: () => new Promise(() => {}),
    localStorage: { getItem: name => storage.get(name), setItem: (name, value) => storage.set(name, value) },
    requestAnimationFrame: fn => { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame: id => frames.delete(id), recordDraw: elapsed => draws.push(elapsed),
  });
  // Exercise the page's real event handlers, settings and frame loop using controlled display timestamps.
  const run = code => vm.runInContext(code, context);
  run(script);
  run('draw = recordDraw');
  function tick(time) {
    now = time;
    assert.ok(frames.size <= 1);
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(time);
  }
  function choose(id, value) {
    element(id).value = value;
    element(id).onchange();
  }
  function hide(hidden) {
    document.hidden = hidden;
    events.get('visibilitychange')();
  }
  return { run, choose, tick, hide, draws, frames, element, events };
}

test('a conversation star uses the native key of its own chart and accepts focus only from the desktop', () => {
  for (const [pathname, valid, wrong] of [
    ['/bridge/' + 'a'.repeat(48) + '/starmap/galaxy', '2048', 'fact:same'],
    ['/starmap/galaxy', 'fact:same', '2048'],
  ]) {
    const chart = openChart({ pathname });
    const send = (id, origin) => chart.events.get('message')({
      source: chart.run('window.parent'), origin, data: { type: 'cetvia:starmap', action: 'focus', id },
    });
    send(wrong, 'file://');
    send(valid, 'https://example.org');
    assert.equal(chart.run('pendingFocus'), '');
    send(valid, 'file://');
    assert.equal(chart.run('pendingFocus'), valid);
  }
});

test('frame rate and quality are independent, persisted choices and old profiles retain automatic timing', () => {
  const options = html.match(/<select id="frameRate"[^>]*>(.*?)<\/select>/)[1];
  assert.deepEqual([...options.matchAll(/value="([^"]+)"/g)].map(match => match[1]), ['auto', '30', '60', '120', '144']);
  for (const previousRate of [undefined, '0', 'invalid']) {
    const storage = new Map([[key, JSON.stringify({ quality: 'balanced', lines: 'all', labels: 'focus', frameRate: previousRate })]]);
    const chart = openChart({ storage });
    assert.equal(chart.run('G.frameRate'), 'auto');
    chart.choose('frameRate', '144');
    chart.choose('quality', 'low');
    assert.deepEqual(JSON.parse(storage.get(key)), { quality: 'low', lines: 'all', labels: 'focus', frameRate: '144' });
    const reopened = openChart({ storage });
    assert.equal(reopened.element('frameRate').value, '144');
    assert.equal(reopened.run('G.frameRate'), '144');
    assert.equal(reopened.run('G.quality'), 'low');
    reopened.choose('frameRate', 'auto');
    chart.events.get('storage')({ key });
    assert.equal(chart.element('frameRate').value, 'auto');
    assert.equal(openChart({ storage }).run('G.frameRate'), 'auto');
  }
});

test('the core stars receive the same damping and boundary force per second at high refresh rates', () => {
  function simulate(rate) {
    const chart = openChart();
    chart.run('G.coreBodies=[{x:140,y:0,z:0,vx:10,vy:0,vz:2}]');
    const step = chart.run('stepThreeBody');
    for (let i = 0; i < rate * 4; i++) step(1 / rate);
    return chart.run('[G.coreBodies[0].x,G.coreBodies[0].vx,G.coreBodies[0].vz]');
  }
  const reference = simulate(60);
  for (const rate of [30,120,144]) {
    const current = simulate(rate);
    for (let i = 0; i < current.length; i++) assert.ok(Math.abs(current[i] - reference[i]) < .1);
  }
});

test('the chart honors requested and available display rates during constant pointer updates', () => {
  for (const [requested, displayHz] of [[30,144],[60,144],[120,144],[120,120],[144,144],[144,60]]) {
    const chart = openChart();
    chart.choose('frameRate', String(requested));
    const invalidate = chart.run('mark');
    for (let index = 0; index <= 10 * displayHz; index++) {
      invalidate();
      chart.tick(index * 1000 / displayHz);
    }
    assert.equal(chart.draws.length, 10 * Math.min(requested, displayHz) + 1, requested + ' FPS at ' + displayHz + ' Hz');
    assert.ok(Math.abs(chart.run('G.sceneTime') - 10) < 1e-7);
    assert.ok(Math.abs(chart.run('G.rotY - ORBIT_VIEW.rotY') - .23) < 1e-7);
  }
});

test('automatic mode respects quality, and missed display callbacks do not produce catch-up draws', () => {
  const chart = openChart();
  chart.choose('quality', 'low');
  for (let i = 0; i <= 144; i++) chart.tick(i * 1000 / 144);
  assert.equal(chart.draws.length, 31);
  chart.choose('frameRate', '60');
  chart.tick(1010);
  chart.tick(1200);  // Several deadlines missed.
  chart.tick(1201);  // No catch-up draw.
  assert.equal(chart.draws.length, 33);
  assert.ok(chart.draws.at(-1) <= .15);
  chart.choose('quality', 'high');
  chart.choose('frameRate', 'auto');
  const before = chart.draws.length;
  for (let i = 0; i <= 144; i++) chart.tick(1300 + i * 1000 / 144);
  assert.equal(chart.draws.length - before, 61);
});

test('hidden charts release their animation callback, and reduced motion only redraws on demand', () => {
  const chart = openChart();
  chart.choose('frameRate', '144');
  chart.tick(0);
  chart.tick(1000 / 144);
  chart.hide(true);
  assert.equal(chart.frames.size, 0);
  chart.tick(4000);
  chart.hide(false);
  chart.tick(5000);
  assert.equal(chart.draws.length, 3);
  assert.equal(chart.draws.at(-1), 0);

  const still = openChart({ reduced: true });
  still.choose('frameRate', '144');
  still.tick(0);
  assert.equal(still.frames.size, 0);
  still.run('mark()');
  still.tick(6);
  still.tick(7);
  assert.deepEqual(still.draws, [0, 0]);
  assert.equal(still.frames.size, 0);
});

function openSelectionFixture({ rate = 120, reduced = false, autoRot = false } = {}) {
  const chart = openChart({ reduced });
  chart.choose('frameRate', String(rate));
  chart.run(`
    G.groups=[{key:'group',label:'Group',count:2}];
    G.visible = ['A','B'].map((id,i) => ({
      id, x: i ? -84 : 86, y: i ? 50 : -65, z: i ? 60 : -25, group:0,
      content:'Synthetic memory '+id, title:id, scope:'other', category:'Topic', subject:'Group', ts:i
    }));
    G.nodes=G.visible; G.byId=new Map(G.visible.map(n=>[n.id,n])); G.visibleIds=new Set(G.byId.keys());
    Object.assign(G,{zoom:.83,cam:640,panX:47,panY:-23,rotX:-.32,rotY:.49});
    setAuto(${autoRot}); draw=(elapsed)=>{recordDraw(elapsed);stepEntry(performance.now(),elapsed);};
  `);
  let ticks = 0;
  chart.tick(0);
  const advance = seconds => {
    for (let i=0; i<Math.round(seconds*rate); i++) chart.tick(++ticks*1000/rate);
  };
  const delayedFrame = seconds => {
    ticks += Math.round(seconds*rate);
    chart.tick(ticks*1000/rate);
  };
  const camera = () => ({ ...chart.run('({zoom:G.zoom,cam:G.cam,panX:G.panX,panY:G.panY,rotX:G.rotX,rotY:G.rotY})') });
  return { ...chart, advance, delayedFrame, camera, select: id => chart.run('selectNode('+JSON.stringify(id)+')'),
    dismiss: () => chart.element('panelX').onclick(),
    escape: () => chart.events.get('keydown')({ key:'Escape', target:{ tagName:'CANVAS' }, preventDefault() {} }) };
}

test('a tall detail card does not relocate the focused star in a single frame', () => {
  const rate = 120, chart = openSelectionFixture({rate});
  const position = () => chart.run("(() => { const n=G.byId.get('A'); return project(n.x,n.y,n.z); })()");
  let previous = position(), worstStep = 0;
  chart.select('A');
  for (let i=0; i<rate*1.5; i++) {
    chart.advance(1/rate);
    const current = position();
    worstStep = Math.max(worstStep,Math.hypot(current.x-previous.x,current.y-previous.y));
    previous = current;
  }
  assert.equal(chart.element('panelTitle').textContent,'A');
  assert.ok(worstStep < 20,'Largest single-frame star movement: '+worstStep.toFixed(1)+' px');
});

test('canceling mid-focus or closing the reading card glides from the displayed pose back to the complete camera', () => {
  for (const rate of [60,120,144]) {
    for (const duringEntry of [true,false]) {
      const chart = openSelectionFixture({rate});
      const initial = chart.camera();
      chart.select('A');
      assert.deepEqual(chart.camera(),initial);
      chart.advance(duringEntry ? .19 : 1.5);
      const before = chart.camera();
      assert.ok(before.zoom > initial.zoom && before.cam < initial.cam);
      if (duringEntry) chart.escape(); else chart.dismiss();
      assert.deepEqual(chart.camera(),before,'Cancel must not change the last displayed frame');
      chart.advance(.12);
      assert.ok(chart.camera().zoom < before.zoom && chart.camera().zoom > initial.zoom,'There must be intermediate frames on the return');
      chart.advance(1.5);
      assert.deepEqual(chart.camera(),initial);
      assert.equal(chart.run('G.selected'),null);
      assert.equal(chart.element('panel').hidden,true);
      assert.equal(chart.run('G.autoRot'),false);
    }
  }
});

test('rapid retargeting and interrupting a return keep the original overview and one focus magnification', () => {
  const chart = openSelectionFixture();
  const initial = chart.camera();
  chart.select('A');
  chart.advance(1.5);
  const focus = chart.camera();
  chart.select('B');
  assert.deepEqual(chart.camera(),focus);
  chart.advance(.17);
  const switching = chart.camera();
  chart.escape();
  assert.deepEqual(chart.camera(),switching);
  chart.advance(.18);
  const returning = chart.camera();
  chart.select('A');
  assert.deepEqual(chart.camera(),returning,'Reopening mid-return must keep the displayed pose');
  chart.advance(.14);
  chart.select('B');
  chart.advance(1.5);
  assert.equal(chart.run('G.selected'),'B');
  assert.equal(chart.element('panelTitle').textContent,'B');
  assert.equal(chart.camera().zoom,focus.zoom);
  assert.equal(chart.camera().cam,focus.cam);
  chart.dismiss();
  chart.advance(1.5);
  assert.deepEqual(chart.camera(),initial);
});

test('a star pressed during a moving return stays the click target until release', () => {
  const chart=openSelectionFixture();
  chart.select('A');
  chart.advance(1);
  chart.dismiss();
  chart.advance(.1);
  chart.run("hitAt=()=>({type:'node',id:'B'})");
  const pointer={button:0,pointerId:1,clientX:510,clientY:365};
  chart.events.get('cv:pointerdown')(pointer);
  chart.advance(.05);
  chart.run("hitAt=()=>({type:'node',id:'A'})");
  chart.events.get('cv:pointerup')(pointer);
  chart.advance(1);
  assert.equal(chart.element('panelTitle').textContent,'B');
});

test('returning restores rotation only after the camera reaches its overview', () => {
  const chart = openSelectionFixture({autoRot:true});
  const initial = chart.camera();
  chart.select('A');
  chart.advance(1.5);
  assert.equal(chart.run('G.autoRot'),false);
  chart.dismiss();
  chart.advance(.1);
  assert.equal(chart.run('G.autoRot'),false,'Autorotation would compete with the return trajectory');
  chart.advance(1.5);
  assert.equal(chart.run('G.autoRot'),true);
  const returned = chart.camera();
  assert.ok(returned.rotY > initial.rotY,'Autorotation resumes after returning');
  assert.deepEqual({...returned,rotY:initial.rotY},initial);
});

test('a missed frame or a background pause does not fast-forward the camera to the end', () => {
  const chart = openSelectionFixture();
  chart.select('A');
  chart.advance(.15);
  const before = chart.camera();
  chart.hide(true);
  chart.delayedFrame(5);
  chart.hide(false);
  chart.delayedFrame(1/120);
  assert.deepEqual(chart.camera(),before);
  chart.delayedFrame(.9);
  const afterStall = chart.camera();
  chart.advance(1.5);
  assert.ok(before.zoom < afterStall.zoom && afterStall.zoom < chart.camera().zoom);
  assert.equal(chart.element('panelTitle').textContent,'A');
});

test('reduced motion immediately opens the selected memory and restores the complete camera when dismissed', () => {
  const chart = openSelectionFixture({reduced:true});
  const initial = chart.camera();
  chart.select('A');
  assert.equal(chart.element('panelTitle').textContent,'A');
  assert.equal(chart.element('panel').hidden,false);
  assert.ok(chart.camera().zoom > initial.zoom);
  chart.dismiss();
  assert.deepEqual(chart.camera(),initial);
  assert.equal(chart.element('panel').hidden,true);
  chart.advance(.1);
  assert.equal(chart.frames.size,0);
});
