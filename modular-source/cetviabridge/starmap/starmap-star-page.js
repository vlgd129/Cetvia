// 记忆星海视图：把 memories 按 depth 画成星环，原话当星尘。
// 受 MemoryConstellations（MIT）的星图启发，但数据结构是我们自己的：
//   depth 0 最内环（最容易想起）、depth 3 最外环（沉底）
//   节点大小 = 重要度，亮度/脉动 = 被想起的次数（hits）
export function starmapStarPageHtml() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>记忆星海 · 小鲸</title>
<style>
  html,body { margin:0; height:100%; background:#05070d; color:#dfe7f2; font:14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif; overflow:hidden; }
  #sky { display:block; width:100vw; height:100vh; cursor:grab; }
  #sky.dragging { cursor:grabbing; }
  header { position:fixed; left:24px; top:18px; pointer-events:none; }
  h1 { margin:0; font-size:16px; font-weight:500; letter-spacing:3px; color:#9fc4ee; opacity:.85; }
  .sub { font-size:12px; color:#5d7695; margin-top:4px; }
  .legend { position:fixed; left:24px; bottom:20px; font-size:12px; color:#6b87a8; line-height:1.9; pointer-events:none; }
  .legend i { display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:6px; vertical-align:middle; }
  #tip { position:fixed; padding:6px 10px; background:rgba(10,16,26,.92); border:1px solid #23344b; border-radius:8px;
         font-size:12.5px; color:#cfe2f7; pointer-events:none; display:none; max-width:320px; }
  #panel { position:fixed; right:24px; top:24px; width:300px; background:rgba(9,14,22,.94); border:1px solid #1e2c40;
           border-radius:12px; padding:16px 18px; display:none; box-shadow:0 10px 40px rgba(0,0,0,.5); }
  #panel h2 { margin:0 0 8px; font-size:13px; font-weight:500; color:#8fb8e6; letter-spacing:1px; }
  #panel .body { font-size:13.5px; color:#dce8f6; white-space:pre-wrap; line-height:1.75; }
  #panel .meta { margin-top:12px; font-size:11.5px; color:#6b87a8; line-height:1.8; }
  #panel .close { position:absolute; right:12px; top:10px; cursor:pointer; color:#5d7695; }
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
</header>
<div class="legend">
  <div><i style="background:#8fd7a5"></i>主人 &nbsp;<i style="background:#9fc0f5"></i>朋友 &nbsp;<i style="background:#e7c390"></i>群 &nbsp;<i style="background:#c9a7f0"></i>她自己</div>
  <div>内环 = 最容易想起 · 外环 = 沉底（仍可搜索）</div>
</div>
<div id="tip"></div>
<div id="panel"><span class="close" onclick="document.getElementById('panel').style.display='none'">×</span><h2></h2><div class="body"></div><div class="meta"></div></div>
<div id="state"></div>
<script>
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
var view = { cx: 0, cy: 0, rot: 0, zoom: 1 };

addEventListener('message', event => {
  if (window.parent === window || event.source !== window.parent ||
      event.data?.type !== 'cetvia:starmap' || event.data.action !== 'glass') return;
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
}
window.addEventListener('resize', resize); resize();

function hash(s) { var h = 2166136261; for (var i=0;i<s.length;i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; }

function layout(data) {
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
      color: SCOPE_COLOR[m.scope] || '#9fc0f5'
    };
  });
  dust = (data.messages || []).slice(0, 400).map(function (msg) {
    var s = hash(msg.text + msg.id);
    return { a: s * Math.PI * 2, r: 160 + hash(msg.id + 'r') * 420, alpha: 0.05 + hash(msg.id) * 0.18, size: 0.6 + hash(msg.text) * 1.1, text: msg.text };
  });
  document.getElementById('sub').textContent = (data.memories || []).length + ' 颗记忆 · ' + (data.messages || []).length + ' 粒星尘 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function draw(t) {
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
  var g = ctx.createRadialGradient(view.cx - 14, view.cy, 0, view.cx - 14, view.cy, 54 * pulse);
  g.addColorStop(0, 'rgba(230,190,120,.95)'); g.addColorStop(1, 'rgba(230,190,120,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(view.cx - 14, view.cy, 54 * pulse, 0, Math.PI * 2); ctx.fill();
  var g2 = ctx.createRadialGradient(view.cx + 14, view.cy, 0, view.cx + 14, view.cy, 54 * pulse);
  g2.addColorStop(0, 'rgba(140,210,190,.95)'); g2.addColorStop(1, 'rgba(140,210,190,0)');
  ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(view.cx + 14, view.cy, 54 * pulse, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;

  // 记忆节点
  for (var j = 0; j < nodes.length; j++) {
    var n = nodes[j];
    var ang = n.angle + view.rot * (0.35 + n.depth * 0.12) + n.jitter;
    var x2 = view.cx + Math.cos(ang) * n.baseR * view.zoom;
    var y2 = view.cy + Math.sin(ang) * n.baseR * 0.62 * view.zoom;
    n._x = x2; n._y = y2;
    var tw = 0.62 + 0.38 * Math.sin(t / 700 + n.angle * 3 + n.hits);
    var glow = ctx.createRadialGradient(x2, y2, 0, x2, y2, n.size * 5);
    glow.addColorStop(0, n.color); glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.35 * tw + Math.min(0.4, n.hits * 0.08);
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(x2, y2, n.size * 5, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = n.color; ctx.beginPath(); ctx.arc(x2, y2, n.size, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    if (hover === j || selected === j) {
      ctx.beginPath(); ctx.arc(x2, y2, n.size + 6, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(220,235,255,.7)'; ctx.lineWidth = 1.2; ctx.stroke();
    }
  }
  view.rot += 0.0006;
  requestAnimationFrame(draw);
}

canvas.addEventListener('mousemove', function (e) {
  var best = -1, bd = 18;
  for (var i = 0; i < nodes.length; i++) {
    var dx = e.clientX - nodes[i]._x, dy = e.clientY - nodes[i]._y;
    var d = Math.sqrt(dx * dx + dy * dy);
    if (d < bd) { bd = d; best = i; }
  }
  hover = best >= 0 ? best : null;
  var tip = document.getElementById('tip');
  if (hover == null) { tip.style.display = 'none'; return; }
  var n = nodes[hover];
  tip.style.display = 'block';
  tip.style.left = (e.clientX + 14) + 'px';
  tip.style.top = (e.clientY + 12) + 'px';
  tip.textContent = n.m.content.slice(0, 60);
  document.getElementById('sky').style.cursor = 'pointer';
});

canvas.addEventListener('click', function () {
  if (hover == null) { document.getElementById('panel').style.display = 'none'; selected = null; return; }
  selected = hover;
  var n = nodes[hover];
  var p = document.getElementById('panel');
  p.style.display = 'block';
  p.querySelector('h2').textContent = SCOPE_NAME[n.m.scope] || n.m.scope;
  p.querySelector('.body').textContent = n.m.content;
  p.querySelector('.meta').innerHTML =
    '层级 depth ' + n.depth + '（' + (n.depth === 0 ? '最易想起' : n.depth === 3 ? '已沉底，仍可搜索' : '需要更明确的线索') + '）<br>' +
    '被想起 ' + n.hits + ' 次 · 重要度 ' + (n.m.importance || 1) + '<br>' +
    '写入 ' + new Date(n.m.ts).toLocaleString('zh-CN', { hour12: false });
});

var drag = null;
canvas.addEventListener('mousedown', function (e) { drag = { x: e.clientX, rot: view.rot }; canvas.classList.add('dragging'); });
window.addEventListener('mouseup', function () { drag = null; canvas.classList.remove('dragging'); });
window.addEventListener('mousemove', function (e) { if (drag) view.rot = drag.rot + (e.clientX - drag.x) * 0.004; });
canvas.addEventListener('wheel', function (e) { e.preventDefault(); view.zoom = Math.max(0.45, Math.min(2.2, view.zoom * (e.deltaY > 0 ? 0.92 : 1.08))); }, { passive: false });

function load() {
  fetch('/api/starmap/view?token=' + encodeURIComponent(token))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d.ok) { document.getElementById('state').textContent = '读取失败：' + (d.error || ''); return; }
      layout(d);
      document.getElementById('state').textContent = '实时 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' 刷新（每 15 秒）';
    })
    .catch(function (e) { document.getElementById('state').textContent = '连不上桥接：' + e.message; });
}
load();
setInterval(load, 15000);
requestAnimationFrame(draw);
</script>
</body></html>`;
}
