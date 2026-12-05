// 记忆星海视图：把 memories 按 depth 画成星环，原话当星尘。
// 受 MemoryConstellations（MIT）的星图启发，但数据结构是我们自己的：
//   depth 0 最内环（最容易想起）、depth 3 最外环（沉底）
//   节点大小 = 重要度，亮度/脉动 = 被想起的次数（hits）
import { installMemoryActions } from './memory-actions.js';
export function starmapStarPageHtml({ nameHtml = '伙伴' } = {}) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>记忆星海 · ${nameHtml}</title>
<style>
  html,body { margin:0; height:100%; background:#05070d; color:#dfe7f2; font:14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif; overflow:hidden; }
  #sky { display:block; width:100vw; height:100vh; cursor:grab; }
  #sky.dragging { cursor:grabbing; }
  header { position:fixed; left:24px; top:18px; pointer-events:none; }
  h1 { margin:0; font-size:16px; font-weight:500; letter-spacing:3px; color:#9fc4ee; opacity:.85; }
  .sub { font-size:12px; color:#5d7695; margin-top:4px; }
  #frameRate { pointer-events:auto; margin-top:8px; padding:3px 6px; border:1px solid #34475d; border-radius:6px;
    background:#101b2b; color:#cfe2f7; font:inherit; font-size:12px; color-scheme:dark; }
  .legend { position:fixed; left:24px; bottom:20px; font-size:12px; color:#6b87a8; line-height:1.9; pointer-events:none; }
  .legend i { display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:6px; vertical-align:middle; }
  #tip { position:fixed; padding:6px 10px; background:rgba(10,16,26,.92); border:1px solid #23344b; border-radius:8px;
         font-size:12.5px; color:#cfe2f7; pointer-events:none; display:none; max-width:320px; }
  #panel { position:fixed; right:24px; top:24px; width:300px; background:rgba(9,14,22,.94); border:1px solid #1e2c40;
           border-radius:12px; padding:16px 18px; box-shadow:0 10px 40px rgba(0,0,0,.5);
           opacity:0; transform:translateY(7px); visibility:hidden; pointer-events:none;
           transition:opacity 180ms ease-out,transform 220ms cubic-bezier(.2,.7,.25,1),visibility 0s linear 220ms; }
  #panel[aria-hidden="false"] { opacity:1; transform:translateY(0); visibility:visible; pointer-events:auto; transition-delay:0s; }
  @media (prefers-reduced-motion:reduce) { #panel { transition:none; transform:none; } }
  #panel h2 { margin:0 0 8px; font-size:13px; font-weight:500; color:#8fb8e6; letter-spacing:1px; }
  #panel .body { font-size:13.5px; color:#dce8f6; white-space:pre-wrap; line-height:1.75; }
  #panel .meta { margin-top:12px; font-size:11.5px; color:#6b87a8; line-height:1.8; white-space:pre-line; }
  #panel .close { position:absolute; right:12px; top:10px; cursor:pointer; color:#8fa6c0; background:none; border:0; font:inherit; }
  #panel { max-width:calc(100vw - 74px); max-height:calc(100vh - 85px); overflow:auto; }
  #memoryActions {display:flex;gap:6px;flex-wrap:wrap}
  #memoryActions button {margin-top:8px;background:#143149;color:#d7eaff;border:1px solid #34536c;border-radius:7px;padding:5px 9px;cursor:pointer}
  #state { position:fixed; right:24px; bottom:20px; font-size:12px; color:#5d7695; }
  :root[data-glass='glass'] :is(#tip,#panel) {
    background:color-mix(in srgb,var(--glass-color) var(--glass-opacity),transparent);
    backdrop-filter:blur(var(--glass-blur)) saturate(118%);
  }
  :root[data-glass='transparent'] :is(#tip,#panel) { background:transparent; backdrop-filter:none; }
</style></head>
<body>
<canvas id="sky"></canvas>
<header>
  <h1>记 忆 星 海</h1>
  <div class="sub" id="sub">载入中…</div>
  <select id="frameRate" aria-label="星图帧率" title="星图目标帧率"><option value="auto">自动帧率</option><option value="30">30 FPS</option><option value="60">60 FPS</option><option value="120">120 FPS</option><option value="144">144 FPS</option></select>
</header>
<div class="legend">
  <div><i style="background:#8fd7a5"></i>主人 &nbsp;<i style="background:#9fc0f5"></i>朋友 &nbsp;<i style="background:#e7c390"></i>群 &nbsp;<i style="background:#c9a7f0"></i>她自己</div>
  <div>内环 = 最容易想起 · 外环 = 沉底（仍可搜索）</div>
</div>
<div id="tip"></div>
<div id="panel" aria-hidden="true" inert><button type="button" id="panelClose" class="close" aria-label="关闭记忆详情">×</button><h2></h2><div class="body"></div><div class="meta"></div><div id="memoryActions"></div></div>
<div id="state"></div>
<script>
var memoryActions=(${installMemoryActions.toString()})();
var SCOPE_SECTOR = {
  owner: { center: 0, span: 1.9 },
  self: { center: Math.PI, span: 1.9 },
  group: { center: -Math.PI / 2, span: 1.2 },
  friend: { center: Math.PI / 2, span: 1.2 }
};
var SCOPE_COLOR = { owner:'#8fd7a5', friend:'#9fc0f5', group:'#e7c390', self:'#c9a7f0' };
var SCOPE_NAME = { owner:'主人', friend:'朋友', group:'群', self:'她自己' };
var token = new URLSearchParams(location.search).get('token') || '';
var nodes = [], dust = [], hover = null, selected = null;
var outlineLevels = new Map();
var panel = document.getElementById('panel');
var packedZoom = null;
var view = { cx: 0, cy: 0, rot: 0, zoom: 1 };
var suspended = false, drawFrame = 0, refreshTimer = 0, request = null, lastRead = 0;
var settingsKey = 'whale.starmap.view.v2', rateControl = document.getElementById('frameRate');
var motion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
var previousDraw = null, nextDraw = null, sceneTime = 0;
function readSettings() {
  try { return JSON.parse(localStorage.getItem(settingsKey)) || {}; } catch { return {}; }
}
function validRate(value) { return ['30','60','120','144'].includes(String(value)) ? String(value) : 'auto'; }
rateControl.value = validRate(readSettings().frameRate);
rateControl.onchange = function () {
  try { localStorage.setItem(settingsKey, JSON.stringify({ ...readSettings(), frameRate:rateControl.value })); } catch {}
  nextDraw = null;
  requestDraw();
};
window.addEventListener('storage', function (event) {
  if (event.key !== settingsKey && event.key !== null) return;
  rateControl.value = validRate(readSettings().frameRate);
  nextDraw = null;
  requestDraw();
});
if (motion) motion.addEventListener('change', function () {
  previousDraw = nextDraw = null;
  requestDraw();
});

addEventListener('message', event => {
  memoryActions.configure(event);
  if (window.parent === window || event.source !== window.parent ||
      event.data?.type !== 'cetvia:starmap') return;
  const action = event.data.action;
  if (action === 'pause' || action === 'resume') {
    suspended = action === 'pause';
    syncActivity();
    return;
  }
  if (action === 'refresh') { if (!suspended && !document.hidden) load(); return; }
  if (action === 'memory-updated') {
    if (!suspended && !document.hidden) { if (request) { request.abort(); request = null; } load(); }
    return;
  }
  if (action !== 'glass') return;
  const { tint, opacity, blur, transparent } = event.data;
  if (typeof tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(tint) || !Number.isFinite(opacity) ||
      opacity < 0 || opacity > 1 || !Number.isFinite(blur) || blur < 0 || blur > 32) return;
  const root = document.documentElement;
  root.dataset.glass = transparent === true ? 'transparent' : 'glass';
  root.style.setProperty('--glass-color', tint);
  root.style.setProperty('--glass-opacity', opacity * 100 + '%');
  root.style.setProperty('--glass-blur', blur + 'px');
});

var canvas = document.getElementById('sky');
var ctx = canvas.getContext('2d');
function resize() {
  canvas.width = window.innerWidth * devicePixelRatio;
  canvas.height = window.innerHeight * devicePixelRatio;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  view.cx = window.innerWidth / 2; view.cy = window.innerHeight / 2;
  requestDraw();
}
window.addEventListener('resize', resize); resize();

function hash(s) { var h = 2166136261; for (var i=0;i<s.length;i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; }

function layout(data) {
  var previous = nodes;
  nodes = (data.memories || []).map(function (m) {
    var seed = hash(m.content);
    var depth = Math.max(0, Math.min(3, Number(m.depth) || 0));
    // 作用域扇区：主人 -0.55~0.55（右侧）、她自己 π±0.55（左侧）、群 -π/2 附近（上）、朋友 π/2 附近（下）
    var sector = SCOPE_SECTOR[m.scope] || { center: 0, span: 2.2 };
    var angle = sector.center + (seed - 0.5) * sector.span;
    return {
      m: m,
      depth: depth,
      baseR: 95 + depth * 82,
      angle: angle,
      jitter: (hash(m.content + 'j') - 0.5) * 0.35,
      size: 4 + Math.min(4, Number(m.importance) || 1) * 1.7 + Math.min(6, Number(m.hits) || 0) * 0.6,
      hits: Number(m.hits) || 0,
      color: SCOPE_COLOR[m.scope] || '#9fc0f5',
      overlap: 1
    };
  });
  if (previous.length && (hover !== null || selected !== null || outlineLevels.size)) {
    // Refreshes can reorder the catalog while the user is reading.
    var byMemory = new Map(nodes.map((n, index) => [memoryKey(n), index]));
    var levels = new Map();
    for (var [index, alpha] of outlineLevels) {
      var next = byMemory.get(memoryKey(previous[index]));
      if (next !== undefined) levels.set(next, alpha);
    }
    outlineLevels = levels;
    clearHover();
    if (selected !== null) {
      selected = byMemory.get(memoryKey(previous[selected])) ?? null;
      if (selected === null) closePanel();
      else showMemory(nodes[selected]);
    }
  }
  packedZoom = null;
  dust = (data.messages || []).slice(0, 400).map(function (msg) {
    var s = hash(msg.text + msg.id);
    return { a: s * Math.PI * 2, r: 160 + hash(msg.id + 'r') * 420, alpha: 0.05 + hash(msg.id) * 0.18, size: 0.6 + hash(msg.text) * 1.1, text: msg.text };
  });
  document.getElementById('sub').textContent = (data.memories || []).length + ' 颗记忆 · ' + (data.messages || []).length + ' 粒星尘 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  requestDraw();
}
function memoryKey(n) {
  var m = n.m;
  return m.id == null ? JSON.stringify([m.scope,m.ts,m.content]) : String(m.id);
}

// The same radial falloff can be scaled for all memories of a given color.
var glowSprites = new Map();
function drawGlow(x, y, radius, color) {
  var sprite = glowSprites.get(color);
  if (!sprite) {
    sprite = document.createElement('canvas');
    sprite.width = sprite.height = 256;
    var surface = sprite.getContext('2d');
    var glow = surface.createRadialGradient(128,128,0,128,128,128);
    glow.addColorStop(0, color); glow.addColorStop(1, 'transparent');
    surface.fillStyle = glow; surface.fillRect(0,0,256,256);
    glowSprites.set(color, sprite);
  }
  ctx.drawImage(sprite, x-radius, y-radius, radius*2, radius*2);
}

function packOverlappingNodes() {
  if (packedZoom === view.zoom) return;
  packedZoom = view.zoom;
  if (nodes.length < 256) return;
  // Same-color cores in a bin are at most four CSS pixels apart, even
  // on the widest part of the ellipse. A shared orbital phase keeps the
  // groups stable throughout rotation. Keep every center for picking.
  var bins = new Map(), turn = Math.PI*2;
  for (var n of nodes) {
    n.overlap = 1;
    var sectors = Math.ceil(turn*n.baseR*view.zoom/4);
    var angle = (n.angle+n.jitter+turn)%turn;
    var key = n.depth+'|'+n.color+'|'+Math.floor(angle*sectors/turn);
    var bin = bins.get(key);
    if (bin) bin.push(n);
    else bins.set(key,[n]);
  }
  for (var group of bins.values()) {
    if (group.length < 4) continue;
    var largest = group[0];
    for (var member of group) {
      member.overlap = 0;
      if (member.size > largest.size) largest = member;
    }
    largest.overlap = group.length;
  }
}

function drawNode(n, t, strength = 1) {
  var tw = 0.62 + 0.38 * Math.sin(t / 700 + n.angle * 3 + n.hits);
  var alpha = 0.35 * tw + Math.min(0.4, n.hits * 0.08);
  ctx.globalAlpha = strength * (n.overlap > 1 ? 1 - Math.pow(1-alpha, Math.min(4,n.overlap)) : alpha);
  drawGlow(n._x, n._y, n.size * 5, n.color);
  ctx.globalAlpha = strength * (n.overlap > 1 ? 1 : 0.9);
  ctx.fillStyle = n.color;
  ctx.beginPath(); ctx.arc(n._x, n._y, n.size, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;
}
function drawOutlines(t, elapsed) {
  if (selected !== null && !outlineLevels.has(selected)) outlineLevels.set(selected,0);
  if (hover !== null && !outlineLevels.has(hover)) outlineLevels.set(hover,0);
  var blend = motion?.matches ? 1 : 1 - Math.exp(-elapsed / 65);
  for (var [index, level] of outlineLevels) {
    var target = index === selected || index === hover ? 1 : 0;
    level += (target - level) * blend;
    if (Math.abs(level - target) < .005) level = target;
    if (!level && !target) { outlineLevels.delete(index); continue; }
    outlineLevels.set(index,level);
    var n = nodes[index];
    if (!n.overlap) drawNode(n,t,level);
    ctx.globalAlpha = level;
    ctx.beginPath(); ctx.arc(n._x, n._y, n.size + 6, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(220,235,255,.7)'; ctx.lineWidth = 1.2; ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function draw(t, elapsed = 0) {
  var W = window.innerWidth, H = window.innerHeight;
  ctx.clearRect(0, 0, W, H);
  // 背景星尘
  for (var i = 0; i < dust.length; i++) {
    var d = dust[i];
    var x = view.cx + Math.cos(d.a + view.rot * 0.15) * d.r * view.zoom;
    var y = view.cy + Math.sin(d.a + view.rot * 0.15) * d.r * 0.62 * view.zoom;
    ctx.globalAlpha = d.alpha;
    ctx.fillStyle = '#7fa8d8';
    ctx.beginPath(); ctx.arc(x, y, d.size, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 同心环（层级）
  for (var ring = 0; ring <= 3; ring++) {
    var rr = (95 + ring * 82) * view.zoom;
    ctx.beginPath();
    ctx.ellipse(view.cx, view.cy, rr, rr * 0.62, 0, 0, Math.PI * 2);
    ctx.strokeStyle = ring === 0 ? 'rgba(120,170,230,.22)' : 'rgba(90,130,180,.10)';
    ctx.lineWidth = 1;
    ctx.setLineDash(ring === 3 ? [3, 6] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 双核心：主人 + 她
  ctx.globalAlpha = .9;
  var pulse = 1 + Math.sin(t / 900) * 0.06;
  drawGlow(view.cx - 14, view.cy, 54 * pulse, 'rgba(230,190,120,.95)');
  drawGlow(view.cx + 14, view.cy, 54 * pulse, 'rgba(140,210,190,.95)');
  ctx.globalAlpha = 1;

  // 记忆节点
  packOverlappingNodes();
  for (var j = 0; j < nodes.length; j++) {
    var n = nodes[j];
    var ang = n.angle + view.rot * (0.35 + n.depth * 0.12) + n.jitter;
    var x2 = view.cx + Math.cos(ang) * n.baseR * view.zoom;
    var y2 = view.cy + Math.sin(ang) * n.baseR * 0.62 * view.zoom;
    n._x = x2; n._y = y2;
    if (n.overlap) drawNode(n,t);
  }
  drawOutlines(t,elapsed);
}
function requestDraw() {
  if (!drawFrame && !document.hidden && !suspended) drawFrame = requestAnimationFrame(frame);
}
function frame(timestamp) {
  drawFrame = 0;
  if (suspended || document.hidden) return;
  var animate = !motion || !motion.matches;
  if (nextDraw === null || timestamp + 0.25 >= nextDraw || !animate) {
    var elapsed = previousDraw === null ? 0 : Math.min(150, Math.max(0, timestamp - previousDraw));
    if (animate) {
      sceneTime += elapsed;
      if (!drag) view.rot += elapsed * 0.000036;
    }
    draw(sceneTime,elapsed);
    previousDraw = timestamp;
    var interval = 1000 / (Number(rateControl.value) || 60);
    var deadline = nextDraw === null ? timestamp : nextDraw;
    nextDraw = deadline + (Math.floor((timestamp + 0.25 - deadline) / interval) + 1) * interval;
  }
  if (animate) requestDraw();
}

function pickStar(x,y) {
  var best = -1, bd = 18 * 18;
  for (var i = 0; i < nodes.length; i++) {
    var dx = x - nodes[i]._x, dy = y - nodes[i]._y;
    var d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  }
  return best >= 0 ? best : null;
}
function clearHover() {
  hover = null;
  document.getElementById('tip').style.display = 'none';
  canvas.style.cursor = '';
  requestDraw();
}
canvas.addEventListener('mouseleave', clearHover);
canvas.addEventListener('mousemove', function (e) {
  var nextHover = pickStar(e.clientX,e.clientY);
  if (hover !== nextHover) { hover = nextHover; requestDraw(); }
  var tip = document.getElementById('tip');
  if (hover == null) { tip.style.display = 'none'; canvas.style.cursor = ''; return; }
  var n = nodes[hover];
  tip.style.display = 'block';
  tip.style.left = (e.clientX + 14) + 'px';
  tip.style.top = (e.clientY + 12) + 'px';
  tip.textContent = n.m.content.slice(0, 60);
  document.getElementById('sky').style.cursor = 'pointer';
});

function closePanel() {
  selected = null;
  panel.inert = true;
  panel.setAttribute('aria-hidden','true');
  requestDraw();
}
function showMemory(n) {
  memoryActions.show(document.getElementById('memoryActions'),n.m);
  panel.querySelector('h2').textContent = SCOPE_NAME[n.m.scope] || n.m.scope;
  panel.querySelector('.body').textContent = n.m.content;
  panel.querySelector('.meta').textContent =
    '层级 depth ' + n.depth + '（' + (n.depth === 0 ? '最易想起' : n.depth === 3 ? '已沉底，仍可搜索' : '需要更明确的线索') + '）\\n' +
    '被想起 ' + n.hits + ' 次 · 重要度 ' + (n.m.importance || 1) + '\\n' +
    '写入 ' + new Date(n.m.ts).toLocaleString('zh-CN', { hour12: false });
}
document.getElementById('panelClose').onclick = closePanel;
canvas.addEventListener('click', function (e) {
  var index = pickStar(e.clientX,e.clientY);
  if (index === null) { clearHover(); closePanel(); return; }
  selected = index;
  showMemory(nodes[index]);
  panel.inert = false;
  panel.setAttribute('aria-hidden','false');
  requestDraw();
});

var drag = null;
canvas.addEventListener('mousedown', function (e) { drag = { x: e.clientX, rot: view.rot }; canvas.classList.add('dragging'); });
window.addEventListener('mouseup', function () { drag = null; canvas.classList.remove('dragging'); });
window.addEventListener('mousemove', function (e) { if (drag) { view.rot = drag.rot + (e.clientX - drag.x) * 0.004; requestDraw(); } });
canvas.addEventListener('wheel', function (e) { e.preventDefault(); view.zoom = Math.max(0.45, Math.min(2.2, view.zoom * (e.deltaY > 0 ? 0.92 : 1.08))); requestDraw(); }, { passive: false });

function load() {
  if (request || suspended || document.hidden) return;
  var active = new AbortController();
  request = active;
  fetch('/api/starmap/view?token=' + encodeURIComponent(token), { signal: active.signal })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (request !== active) return;
      if (!d.ok) { document.getElementById('state').textContent = '读取失败：' + (d.error || ''); return; }
      layout(d);
      lastRead = Date.now();
      document.getElementById('state').textContent = '实时 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' 刷新（每 15 秒）';
    })
    .catch(function (e) { if (request === active) document.getElementById('state').textContent = '连不上桥接：' + e.message; })
    .finally(function () { if (request === active) request = null; });
}
function syncActivity() {
  if (document.hidden || suspended) {
    cancelAnimationFrame(drawFrame);
    clearInterval(refreshTimer);
    drawFrame = refreshTimer = 0;
    previousDraw = nextDraw = null;
    if (request) { request.abort(); request = null; }
    return;
  }
  if (!refreshTimer) {
    if (Date.now() - lastRead >= 15000) load();
    refreshTimer = setInterval(load, 15000);
  }
  requestDraw();
}
document.addEventListener('visibilitychange', syncActivity);
syncActivity();
</script>
</body></html>`;
}
