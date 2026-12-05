// 记忆星图 · 三维分组版（纯 Canvas 2D，无外部资源，不联网）
// 结构：中心一个主体（她），周围按「人/关系」分成若干星座团，每团有自己的光晕和标签；
// 团内节点力导向，团与团之间只保留少量细连线，避免糊成一团。
export function starmapGalaxyPageHtml({ nameHtml = '伙伴', nameJs = '"伙伴"' } = {}) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>记忆星图 · ${nameHtml}</title>
<style>
  html,body{margin:0;height:100%;background:#04060c;color:#dbe6f5;overflow:hidden;
    font:13px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;}
  #cv{display:block;width:100vw;height:100vh;cursor:grab;}
  #cv.drag{cursor:grabbing;}
  header{position:fixed;left:22px;top:16px;pointer-events:none;}
  h1{margin:0;font-size:15px;letter-spacing:6px;color:#9fc4ee;font-weight:500;opacity:.9;}
  .sub{font-size:11.5px;color:#5f7c9e;margin-top:5px;}
  .hud{position:fixed;right:18px;top:16px;text-align:right;font-size:11.5px;color:#5f7c9e;pointer-events:none;line-height:1.9;}
  .legend{position:fixed;left:22px;bottom:18px;font-size:11.5px;color:#6d8aac;line-height:1.9;pointer-events:none;}
  .legend i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle;}
  .btns{position:fixed;right:18px;bottom:18px;display:flex;gap:8px;}
  .btn{background:rgba(16,24,36,.85);border:1px solid #22344c;color:#a8c3e0;border-radius:8px;
       padding:6px 12px;font-size:12px;cursor:pointer;user-select:none;}
  .btn.on{background:#1d3550;border-color:#3b6ea5;color:#fff;}
  #panel{position:fixed;right:18px;top:64px;width:310px;max-height:70vh;overflow:auto;
    background:rgba(8,13,21,.94);border:1px solid #1e2c40;border-radius:12px;padding:15px 17px;display:none;
    box-shadow:0 12px 44px rgba(0,0,0,.55);}
  #panel h2{margin:0 0 8px;font-size:12.5px;color:#8fb8e6;font-weight:500;letter-spacing:1px;}
  #panel .body{font-size:13px;color:#dce8f6;white-space:pre-wrap;line-height:1.8;}
  #panel .field{margin:10px 0 0;}
  #panel .field b{display:block;font-size:11px;color:#7fa6d0;font-weight:500;letter-spacing:1px;margin-bottom:3px;}
  #panel .field div{font-size:12.5px;color:#cfdcec;line-height:1.75;white-space:pre-wrap;}
  #panel .meta{margin-top:11px;font-size:11.5px;color:#6d8aac;line-height:1.9;}
  #panel .close{position:absolute;right:12px;top:9px;cursor:pointer;color:#5f7c9e;}
  #timebar{position:fixed;left:50%;transform:translateX(-50%);bottom:14px;display:flex;align-items:center;gap:10px;
  padding:8px 14px;background:rgba(9,15,24,.82);border:1px solid #22344c;border-radius:12px;font-size:12px;color:#cfe2f7;
  z-index:6;backdrop-filter:blur(4px);max-width:min(92vw,720px);}
#timebar button{background:none;border:1px solid #2c4259;color:#cfe2f7;border-radius:7px;padding:3px 9px;cursor:pointer;font-size:12px;}
#timebar button:hover{border-color:#4d7196;}
#timebar input[type=range]{width:min(52vw,380px);accent-color:#7fb3e0;}
#timebar .date{min-width:86px;text-align:center;color:#9fc0f5;font-variant-numeric:tabular-nums;}
#temp{position:fixed;left:16px;bottom:88px;width:236px;padding:10px 12px;background:rgba(9,15,24,.82);
  border:1px solid #22344c;border-radius:11px;font-size:12px;color:#cfe2f7;z-index:6;line-height:1.85;}
#temp b{font-weight:600;color:#9fc0f5;display:block;margin-bottom:4px;}
#tempBody span{display:inline-block;margin-right:8px;color:#8fb8e6;}
#tempWarn{margin-top:6px;color:#e7c390;font-size:11.5px;}
#tempWarn b{color:#e7c390;}
#tempWarn i{display:block;cursor:pointer;color:#cfe2f7;font-style:normal;padding:1px 0;}
#tempWarn i:hover{color:#fff;text-decoration:underline;}
#tip{position:fixed;padding:5px 9px;background:rgba(9,15,24,.92);border:1px solid #22344c;border-radius:7px;
    font-size:12px;color:#cfe2f7;pointer-events:none;display:none;max-width:280px;}

/* LOADER_V1：载入动画（一圈呼吸光环 + 三个游动的小点 + 一句人话） */
#loader{position:fixed;inset:0;z-index:99;display:flex;flex-direction:column;align-items:center;justify-content:center;
  background:radial-gradient(ellipse at 50% 45%, #0b1a2a 0%, #050b12 70%);transition:opacity .7s ease, visibility .7s ease}
#loader.done{opacity:0;visibility:hidden}
#loader .ring{width:86px;height:86px;border-radius:50%;border:1px solid rgba(159,192,245,.35);
  box-shadow:0 0 0 0 rgba(159,192,245,.25);animation:pulse 2.1s ease-out infinite}
#loader .ring::after{content:"";position:absolute;width:86px;height:86px;border-radius:50%;
  border-top:1px solid rgba(214,236,255,.9);animation:spin 1.6s linear infinite}
#loader .dots{display:flex;gap:9px;margin-top:22px}
#loader .dots i{width:7px;height:7px;border-radius:50%;background:#9fc0f5;opacity:.25;animation:swim 1.5s ease-in-out infinite}
#loader .dots i:nth-child(2){animation-delay:.2s}
#loader .dots i:nth-child(3){animation-delay:.4s}
#loader .txt{margin-top:18px;color:#bcd4f0;font-size:13px;letter-spacing:.12em}
#loader .sub2{margin-top:8px;color:#6f89a8;font-size:11px;letter-spacing:.08em}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(159,192,245,.28)}70%{box-shadow:0 0 0 26px rgba(159,192,245,0)}100%{box-shadow:0 0 0 0 rgba(159,192,245,0)}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes swim{0%,100%{opacity:.2;transform:translateY(0)}50%{opacity:1;transform:translateY(-5px)}}
</style></head>
<body>
<canvas id="cv"></canvas>
<div id="loader"><div class="ring"></div><div class="dots"><i></i><i></i><i></i></div>
  <div class="txt">正在把记忆铺成星空</div><div class="sub2" id="loaderSub">连接记忆库…</div></div>
<header><h1>记 忆 星 图</h1><div class="sub" id="sub">载入中…</div></header>
<div class="hud" id="hud"></div>
<div class="legend">
  <div><i style="background:#8fd7a5"></i>主人 &nbsp;<i style="background:#9fc0f5"></i>朋友 &nbsp;<i style="background:#e7c390"></i>群 &nbsp;<i style="background:#c9a7f0"></i>她自己</div>
  <div>滚轮缩放 · 右键/Shift 拖拽平移 · 双击复位 · 空格暂停 · 星座团名字随机浮现，指过去就亮</div>
</div>
<div class="btns"><div class="btn on" id="btnRot">自动旋转</div><div class="btn" id="btnReset">复位</div><div class="btn" id="btnWall">存壁纸</div><div class="btn" id="btnAge">年轮</div></div>
<div id="temp"><b>记忆体温</b><div id="tempBody">载入中…</div><div id="tempWarn"></div></div>
<div id="timebar"><button id="tbPlay">▶</button><input type="range" id="tbRange" min="0" max="100" value="100"><span class="date" id="tbDate">全部</span></div>
<div id="tip"></div>
<div id="panel"><span class="close" id="pclose">×</span><h2></h2><div class="body"></div><div class="meta"></div></div>
<script>
'use strict';
const TOKEN = new URLSearchParams(location.search).get('token') || '';
const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
window.onerror = (m, s2, l, col, err) => { const el = document.getElementById('sub'); if (el) el.textContent = 'JS错误 ' + m + ' @' + l + ':' + col + ' | ' + String((err && err.stack) || '').slice(0, 220); return false; };
let W = 0, H = 0, DPR = Math.min(2, window.devicePixelRatio || 1);
const SCOPE = { owner:'#8fd7a5', friend:'#9fc0f5', group:'#e7c390', self:'#c9a7f0' };
const SCOPE_NAME = { owner:'主人', friend:'朋友', group:'群', self:'她自己' };
const G = { nodes: [], edges: [], groups: [], rotY: .6, rotX: -.30, autoRot: true, zoom: 2.0, panX: 0, panY: 0, paused: false, hover: null, t: 0, meteors: [], dust: [], nebula: null, worldR: 880, raw: 0, shown: 0,
  tsMin: 0, tsMax: 0, tsCut: 0, playing: false, lastProjs: [], ageMode: false, ageRings: [], lastData: null,
  mx: null, my: null };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0); }
function rnd(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function resize() { W = innerWidth; H = innerHeight; cv.width = W * DPR; cv.height = H * DPR; cv.style.width = W + 'px'; cv.style.height = H + 'px'; ctx.setTransform(DPR, 0, 0, DPR, 0, 0); }
addEventListener('resize', resize); resize();

const STOP = new Set(['这个','那个','什么','自己','一个','我们','他们','就是','还是','可以','已经','因为','所以','但是','然后','现在','今天','时候','觉得','知道','喜欢','东西','事情','一下','有点','不会','不要','不是','没有','如果','这样','那样','一样','起来','出来','回来','以后','之前','之后','里面','外面','一直','真的','其实','只是','而且','或者','还有','虽然','不过','可能','应该','需要','感觉','记得']);
function entitiesOf(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/[A-Za-z0-9_]{2,}/g)) if (m[0].length <= 18) out.add(m[0].toLowerCase());
  for (const seg of String(text).replace(/[^\\u4e00-\\u9fff]+/g, ' ').split(/\\s+/)) {
    for (let len = 4; len >= 2; len -= 1) for (let i = 0; i + len <= seg.length; i += 1) {
      const w = seg.slice(i, i + len); if (!STOP.has(w)) out.add(w);
      if (out.size > 60) break;
    }
    if (out.size > 60) break;
  }
  return [...out];
}
function personsOf(subject) { return String(subject || '').split(/[、,，\\/\\s]+/).map((s) => s.trim()).filter((s) => s && s.length <= 12); }
function retentionOf(m) {
  const age = Math.max(0, (Date.now() - Number(m.ts || Date.now())) / 86400000);
  return clamp(0.30 + 0.55 * Math.exp(-age / 30) + Math.min(0.30, Number(m.hits || 0) * 0.06) - Number(m.depth || 0) * 0.10, 0, 1);
}

function groupKeyOf(m, persons) {
  if (persons.length) {
    // 自我记忆涉及多个人物时，优先归入伙伴的分组
    if (m.scope === 'self') {
      const self = persons.find((x) => x.includes(${nameJs}) || x.includes('我'));
      if (self) return 'p:' + self;
    }
    return 'p:' + persons[0];
  }
  return 's:' + (SCOPE[m.scope] ? m.scope : 'owner');
}
function groupLabelOf(key) {
  if (key.startsWith('p:')) return key.slice(2);
  const s = key.slice(2);
  return SCOPE_NAME[s] || s;
}

const EMO_WORDS = /喜欢|难过|开心|心疼|担心|怕|爱|讨厌|生气|哭|笑|暖|甜/;
function clarityOf(m) {
  const age = Math.max(0.01, (Date.now() - (Number(m.ts) || Date.now())) / 86400000);
  const imp = clamp(Number(m.importance || 1) / 4, .05, 1);
  const hits = Math.max(0, Number(m.hits || 0));
  const emo = EMO_WORDS.test(String(m.content || '')) ? 1.2 : 1.0;
  const stability = Math.max(0.5, 6 * (0.6 + 2.4 * imp) * (1 + 0.9 * Math.log(1 + hits)) * emo);
  return Math.exp(-age / stability);
}
const TEMP_STAGES = [[0.85, '刻在心里'], [0.7, '记得清楚'], [0.5, '还新鲜'], [0.3, '有点模糊'], [0.15, '快忘了'], [0, '几乎想不起']];
function stageOf(c) { for (const [min, name] of TEMP_STAGES) if (c >= min) return name; return '几乎想不起'; }
function updateTemperature() {
  const buckets = {};
  for (const n of G.nodes) { n.stage = stageOf(n.clarity); buckets[n.stage] = (buckets[n.stage] || 0) + 1; }
  const body = document.getElementById('tempBody');
  if (body) body.innerHTML = TEMP_STAGES.map(([, name]) => '<span>' + name + ' ' + (buckets[name] || 0) + '</span>').join('');
  const warn = document.getElementById('tempWarn');
  if (warn) {
    const risky = G.nodes.filter((n) => n.importance < 0.7).sort((a, b2) => a.clarity - b2.clarity).slice(0, 5);
    warn.innerHTML = risky.length
      ? '<b>最该被想起</b>' + risky.map((n) => '<i data-node="' + n.idx + '">' + n.content.slice(0, 16) + '…（' + Math.round(n.clarity * 100) + '%）</i>').join('')
      : '';
    warn.querySelectorAll('[data-node]').forEach((el) => { el.onclick = () => { const n = G.nodes[Number(el.dataset.node)]; if (n) G.focus = n.idx; }; });
  }
}

function layout() {
  // 直接按螺旋臂锚点摆位（不做物理迭代，稳定且快）：团内散开、团间不重叠
  G.nodes.forEach((n) => {
    const g = G.groups[n.group] || G.groups[0];
    const a1 = (hash(n.id + 'a') % 628) / 100;
    const a2 = (hash(n.id + 'r') % 100) / 100;
    const rr = g.spread * (0.15 + 1.05 * Math.sqrt(a2));
    const el = ((hash(n.id + 'e') % 100) / 100 - 0.5) * g.spread * 0.5;
    n.x = g.cx + Math.cos(a1) * rr;
    n.y = g.cy + el;
    n.z = g.cz + Math.sin(a1) * rr;
    n.anchorX = n.x; n.anchorY = n.y; n.anchorZ = n.z;
  });
}

// LOGSPIRAL_V1：把 u∈[0,1) 映射到两条对数螺旋臂上的一点（世界坐标）
function pointOnArm(u, armSeed, g1, g2) {
  const R = 880;
  const r = 25 + R * Math.pow(u, 1.35);
  const arm = armSeed < 0.5 ? 0 : 1;
  const width = 0.16 + 0.40 * Math.pow(r / R, 0.9);   // 越外臂越宽
  const disk = g2 > 0.72; // 约 36% 落在盘面（不是臂上），填补臂间
  const theta = disk ? g1 * 3.14159 : (arm * Math.PI + 2.35 * Math.log(1 + r / 55) + g1 * width);
  const jr = g2 * (5 + 0.035 * r);
  const rr = r + jr;
  return {
    x: Math.cos(theta) * rr,
    z: Math.sin(theta) * rr,
    y: g1 * (5 + 26 * (r / R))
  };
}

// BGIMG_V1：一次画好的银河底图（8 万粒子），之后每帧只贴图并整体缓慢旋转
function buildGalaxyBG() {
  const S = 1100;
  const cv2 = document.createElement('canvas');
  cv2.width = cv2.height = S;
  const c2 = cv2.getContext('2d');
  c2.fillStyle = 'rgba(4,6,12,0)';
  c2.clearRect(0, 0, S, S);
  const cx = S / 2, cy = S / 2, R = S * 0.46;
  const rnd3 = rnd(777001);
  const gauss = () => (rnd3() + rnd3() + rnd3() - 1.5) / 1.5;
  for (let i = 0; i < 80000; i += 1) {
    const u = rnd3();
    const r = R * Math.pow(u, 1.55);
    const arm = rnd3() < 0.5 ? 0 : 1;
    const disk = rnd3() < 0.30;
    const width = 0.10 + 0.55 * Math.pow(r / R, 0.85);
    const th = disk
      ? rnd3() * 6.283
      : arm * Math.PI + 2.6 * Math.log(1 + r / 28) + gauss() * width;
    const jr = (gauss()) * (4 + 0.03 * r);
    const x = cx + Math.cos(th) * (r + jr);
    const y = cy + Math.sin(th) * (r + jr) * 0.46;
    const coreMix = Math.max(0, 1 - r / (R * 0.42));
    let col;
    if (coreMix > 0.15) col = 'rgba(255,' + Math.round(200 + 30 * coreMix) + ',' + Math.round(150 + 60 * coreMix) + ',';
    else col = 'rgba(' + Math.round(170 + 40 * (1 - r / R)) + ',' + Math.round(195 + 30 * (1 - r / R)) + ',245,';
    const a = 0.05 + 0.20 * Math.pow(1 - r / R, 0.8) * (0.5 + rnd3() * 0.9);
    c2.fillStyle = col + a.toFixed(3) + ')';
    const sz = rnd3() < 0.06 ? 1.7 : 1;
    c2.fillRect(x, y, sz, sz);
  }
  // 中心核球：几层椭圆光
  for (const L of [[0.30, 0.10, 'rgba(255,226,170,0.20)'], [0.16, 0.055, 'rgba(255,240,205,0.30)'], [0.07, 0.03, 'rgba(255,250,235,0.45)']]) {
    const g2 = c2.createRadialGradient(cx, cy, 0, cx, cy, R * L[0]);
    g2.addColorStop(0, L[2]); g2.addColorStop(1, 'rgba(0,0,0,0)');
    c2.save(); c2.translate(cx, cy); c2.scale(1, L[1] / L[0]); c2.translate(-cx, -cy);
    c2.fillStyle = g2; c2.beginPath(); c2.arc(cx, cy, R * L[0], 0, 6.283); c2.fill(); c2.restore();
  }
  G.bgImg = cv2;
}

function buildDeco() {
  // TRUE3D_V1：6000 颗三维星尘（真 3D 点，不是贴图）
  const rnd2 = rnd(20261103);
  const gauss = () => (rnd2() + rnd2() + rnd2() - 1.5) / 1.5;
  G.deco = [];
  for (let i = 0; i < 6000; i += 1) {
    const pt = armPoint3D(rnd2(), rnd2(), gauss(), gauss(), rnd2());
    G.deco.push({ x: pt.x, y: pt.y, z: pt.z, a: 0.10 + rnd2() * 0.30, s: 0.7 + rnd2() * 1.1 });
  }
}

// TRUE3D_V1：世界坐标下的三维螺旋臂取点（薄盘 + 中心凸起）
function armPoint3D(u, armSeed, g1, g2, g3) {
  const R = 900;
  const r = 40 + R * Math.pow(u, 1.45);
  const arm = armSeed < 0.5 ? 0 : 1;
  const disk = g3 > 0.62;                       // 约 38% 落在盘面，填臂间空隙
  const width = 0.14 + 0.45 * Math.pow(r / R, 0.85);
  const th = disk ? g1 * 3.14159 : (arm * Math.PI + 2.4 * Math.log(1 + r / 30) + g1 * width);
  const jr = g2 * (6 + 0.04 * r);
  const rr = r + jr;
  return {
    x: Math.cos(th) * rr,
    y: g3 * (6 + 34 * (r / R)),                 // 薄盘：越外越薄
    z: Math.sin(th) * rr
  };
}

function galaxyArms() {
  // CLUSTER_RING_V1：15 个团沿一个大椭圆摆开（每团一块地），团内星星围着团心
  const RING = 640, N2 = Math.max(1, G.groups.length);
  G.groups.forEach((g, i) => {
    const a = (i / N2) * Math.PI * 2 - Math.PI / 2;
    g.cx = Math.cos(a) * RING;
    g.cy = Math.sin(a) * RING * 0.62;
    g.cz = 0;
  });
  const gaussOf = (n, key) => (((hash(n.id + key) % 1000) / 1000) + ((hash(n.id + key + '2') % 1000) / 1000) + ((hash(n.id + key + '3') % 1000) / 1000) - 1.5) / 1.2;
  G.nodes.forEach((n) => {
    const g = G.groups[n.group] || G.groups[0];
    n.x = g.cx + gaussOf(n, 'gx') * g.spread * 0.8;
    n.y = g.cy + gaussOf(n, 'gy') * g.spread * 0.8;
    n.z = g.cz + gaussOf(n, 'gz') * g.spread * 0.5;
    n.anchorX = g.cx; n.anchorY = g.cy; n.anchorZ = g.cz;
  });
  G.worldR = 640;
  G.deco = [];
}

function build(data) {
  const raw = (data.memories || []).filter((m) => String(m.content || '').trim());
  G.raw = raw.length;
  G.pendingInitTime = true;
  G.edges = [];
  const list = raw.map((m) => ({ m, retention: retentionOf(m) })).filter((x) => x.retention >= 0.05);
  G.shown = list.length;
  const N = list.length;
  G.worldR = clamp(190 + N * 6, 190, 620);

  const map = new Map();
  for (const { m, retention } of list) {
    const persons = personsOf(m.subject);
    const key = groupKeyOf(m, persons);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ m, retention, persons });
  }
  const keys = [...map.keys()].sort((a, b) => map.get(b).length - map.get(a).length);
  const GCOUNT = Math.max(1, keys.length);
  G.groups = keys.map((key, gi) => {
    const items = map.get(key);
    // GALAXY_SPIRAL：两条螺旋臂，越往外越散，像银河而不是一圈环
    const arm = gi % 2;
    const t01 = GCOUNT > 1 ? gi / GCOUNT : 0;
    const ang = arm * Math.PI + t01 * Math.PI * 2.4;
    const elev = ((hash(key) % 100) / 100 - 0.5) * 0.45;
    const dist = G.worldR * (0.34 + 0.86 * t01);
    const cx = Math.cos(ang) * dist;
    const cy = Math.sin(ang) * dist * 0.62;
    const cz = elev * dist * 0.18;
    const spread = Math.min(70, 18 + Math.sqrt(items.length) * 9);
    const color = key.startsWith('p:') ? '#8fb8e6' : (SCOPE[key.slice(2)] || '#8fb8e6');
    const scopeOfGroup = (items[0] && items[0].m && items[0].m.scope) || 'owner';
    return { key, label: groupLabelOf(key), scope: scopeOfGroup, items, cx, cy, cz, spread, color, count: items.length,
      _lab: { a: 0, mode: 'rest', until: 0 } };
  });

  G.nodes = [];
  G.groups.forEach((g, gi) => {
    const rand = rnd(hash(g.key) + 7);
    g.items.forEach(({ m, retention, persons }) => {
      const id = String(m.id ?? G.nodes.length);
      const r2 = rnd(hash(id + String(m.content)));
      const u = r2() * 2 - 1, th = r2() * Math.PI * 2, s = Math.sqrt(1 - u * u);
      const rr = g.spread * Math.cbrt(r2());
      const n = {
        id, content: String(m.content || ''), scope: SCOPE[m.scope] ? m.scope : 'owner',
        importance: clamp(Number(m.importance || 1) / 4, .05, 1), retention,
        ts: Number(m.ts) || Number(m.createdAt) || 0,
        ageDays: (Date.now() - (Number(m.ts) || Date.now())) / 86400000,
        clarity: clarityOf(m),
        stage: '',
        persons, entities: entitiesOf(m.content).slice(0, 6),
        pts: 4 + (hash(id) % 3) * 2, spin: (hash(id + 'r') % 628) / 100,
        group: gi,
        anchorX: g.cx, anchorY: g.cy, anchorZ: g.cz,
        x: g.cx + s * Math.cos(th) * rr, y: g.cy + u * rr, z: g.cz + s * Math.sin(th) * rr,
        idx: G.nodes.length
      };
      G.nodes.push(n);
    });
  });

  galaxyArms();

  const grams = G.nodes.map((n) => {
    const set = new Map(), s = n.content.replace(/[^\\u4e00-\\u9fffA-Za-z0-9]/g, '');
    for (let i = 0; i + 2 <= s.length; i += 1) { const g = s.slice(i, i + 2); set.set(g, (set.get(g) || 0) + 1); }
    return set;
  });
  const cos = (a, b) => { let dot = 0, na = 0, nb = 0; a.forEach((v, k) => { na += v * v; const w = b.get(k); if (w) dot += v * w; }); b.forEach((v) => { nb += v * v; }); return na && nb ? dot / Math.sqrt(na * nb) : 0; };
  const cand = [];
  for (let i = 0; i < N; i += 1) for (let j = i + 1; j < N; j += 1) {
    const a = G.nodes[i], b = G.nodes[j];
    const same = a.group === b.group;
    let w = 0;
    if (a.persons.some((p) => b.persons.includes(p))) w += .5;
    const se = a.entities.filter((e) => b.entities.includes(e)).length;
    if (se) w += Math.min(.45, se * .16);
    const cs = cos(grams[i], grams[j]);
    if (cs > .2) w += (cs - .2) * 1.2;
    if (!same) w *= .35;
    if (w > .34) cand.push({ a: i, b: j, w: Math.min(1, w), same }); // CLEAN_V2 更严的门槛
  }
  const per = new Map();
  cand.sort((p, q) => q.w - p.w).forEach((e) => {
    const ka = per.get(e.a) || 0, kb = per.get(e.b) || 0;
    // 团内最多 5 条；团间（纤维束）每个节点最多 3 条，让分区之间始终连着
    const lim = e.same ? 3 : 1; // CLEAN_V2 少连线，画面才干净
    if (ka >= lim || kb >= lim) return;
    per.set(e.a, ka + 1); per.set(e.b, kb + 1);
    G.edges.push(e);
  });

  // GALAXY_SPIRAL：不再强制团间连线（那一堆长线就是"乱"的来源）

  G.nodes.forEach((n) => {
    const r = ageRadiusOf(n.ageDays);
    const ang = (hash(n.id) % 628) / 100;
    const elev = ((hash(n.id + 'e') % 100) / 100 - 0.5) * 0.5;
    n.x = Math.cos(ang) * Math.cos(elev) * r;
    n.y = Math.sin(elev) * r;
    n.z = Math.sin(ang) * Math.cos(elev) * r;
    n.anchorX = n.x; n.anchorY = n.y; n.anchorZ = n.z;
  });
  G.worldR = 560;
}
function drawAgeRings() {
  if (!G.ageMode) return;
  for (const ring of G.ageRings) {
    ctx.beginPath();
    let first = true;
    for (let a = 0; a <= 48; a += 1) {
      const th = (a / 48) * Math.PI * 2;
      const p = project(Math.cos(th) * ring.r, 0, Math.sin(th) * ring.r);
      if (first) { ctx.moveTo(p.x, p.y); first = false; } else ctx.lineTo(p.x, p.y);
    }
    ctx.globalAlpha = .18; ctx.strokeStyle = 'rgba(150,195,240,1)'; ctx.lineWidth = 1; ctx.stroke();
    const lp = project(ring.r, 0, 0);
    ctx.globalAlpha = .5; ctx.fillStyle = '#8fb8e6';
    ctx.font = '11px "Microsoft YaHei",sans-serif';
    ctx.fillText(ring.d + ' 天', lp.x + 4, lp.y - 4);
  }
  ctx.globalAlpha = 1;
}

function project(x, y, z) {
  const cy = Math.cos(G.rotY), sy = Math.sin(G.rotY), cx = Math.cos(G.rotX), sx = Math.sin(G.rotX);
  let X = x * cy - z * sy, Z = x * sy + z * cy;
  let Y = y * cx - Z * sx; Z = y * sx + Z * cx;
  const focal = 1000, scale = focal / (focal + Z + G.worldR * 0.75);
  return { x: W / 2 + G.panX + X * scale * G.zoom, y: H / 2 + G.panY + Y * scale * G.zoom, s: scale, z: Z };
}

function computeTimeRange() {
  const ts = G.nodes.map((n) => n.ts).filter((v) => v > 0);
  G.tsMin = ts.length ? Math.min(...ts) : 0;
  G.tsMax = ts.length ? Math.max(...ts) : 0;
  G.tsCut = G.tsMax;
  const bar = document.getElementById('timebar');
  if (bar) bar.style.display = ts.length ? 'flex' : 'none';
  updateTimeLabel();
}

function visibleNodes() {
  if (!G.tsCut || G.tsCut >= G.tsMax) return G.nodes;
  return G.nodes.filter((n) => !n.ts || n.ts <= G.tsCut);
}

function fmtDate(ms) {
  if (!ms) return '全部';
  const d = new Date(ms);
  return (d.getMonth() + 1) + '/' + d.getDate();
}

function updateTimeLabel() {
  const el = document.getElementById('tbDate');
  if (!el) return;
  el.textContent = G.tsCut >= G.tsMax ? '全部' : fmtDate(G.tsCut);
}

function ageRadiusOf(days) { return 120 + Math.log(1 + Math.max(0.02, days)) * 90; }

function applyAgeLayout() {
  if (!G.nodes.length) return;
  G.ageRings = [1, 3, 10, 30].map((d) => ({ d, r: ageRadiusOf(d) }));
  G.nodes.forEach((n) => {
    const r = ageRadiusOf(n.ageDays);
    const ang = (hash(n.id) % 628) / 100;
    const elev = ((hash(n.id + 'e') % 100) / 100 - 0.5) * 0.5;
    n.x = Math.cos(ang) * Math.cos(elev) * r;
    n.y = Math.sin(elev) * r;
    n.z = Math.sin(ang) * Math.cos(elev) * r;
    n.anchorX = n.x; n.anchorY = n.y; n.anchorZ = n.z;
  });
  G.worldR = 560;
}

function dimHint(s2) {
  const dims = s2 && s2.dims ? s2.dims : {};
  const top = Object.keys(dims).filter((k) => Number(dims[k]) >= 55).slice(0, 2);
  if (!top.length) return '';
  const names2 = { joy: '开心', steady: '踏实', sweet: '甜蜜', ache: '心疼', worry: '担心', sad: '难过', jealous: '吃醋' };
  return '心里现在最突出的是「' + top.map((k) => names2[k] || k).join('」「') + '」。';
}

function star(x, y, r, pts, rot, color, alpha) {
  // 发光点：白热核心 + 颜色晕
  const core = Math.max(0.55, r * 0.5);
  const halo = Math.max(1.8, r * 2.4);
  ctx.globalAlpha = Math.min(1, alpha * 1.15);
  const g1 = ctx.createRadialGradient(x, y, 0, x, y, halo);
  g1.addColorStop(0, '#ffffff');
  g1.addColorStop(0.18, color);
  g1.addColorStop(0.55, color + '66');
  g1.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g1;
  ctx.beginPath(); ctx.arc(x, y, halo, 0, 6.283); ctx.fill();
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(x, y, core, 0, 6.283); ctx.fill();
}

function background(t) {
  if (!G.nebula || G.nebula.w !== W) {
    G.nebula = { w: W, blobs: [] };
    const rand = rnd(99);
    for (let i = 0; i < 6; i += 1) G.nebula.blobs.push({ x: rand() * W, y: rand() * H, r: (.2 + rand() * .4) * Math.max(W, H), c: ['#12305a', '#1b2a55', '#0f3b46', '#241f4d'][i % 4], a: .10 + rand() * .08 });
    G.dust = [];
    const r2 = rnd(31), count = G.nodes.length > 120 ? 700 : 900; // CLEAN_V2 星尘减半
    for (let i = 0; i < count; i += 1) G.dust.push({ a: r2() * 6.283, r: .05 + Math.pow(r2(), .7) * 1.6, y: (r2() - .5) * .35, s: .3 + r2() * .9, al: .03 + r2() * .18 });
  }
  // CLUSTER_BACK_V1：星云 + 环形星尘
  for (const b of G.nebula.blobs) {
    const g2 = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
    g2.addColorStop(0, b.c); g2.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = b.a; ctx.fillStyle = g2;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.283); ctx.fill();
  }
  ctx.globalAlpha = 1;
  const cx0 = W / 2 + G.panX, cy0 = H / 2 + G.panY;
  for (const d of G.dust) {
    const a = d.a + G.rotY * 0.2;
    const rx = Math.cos(a) * d.r * Math.min(W, H) * 0.46;
    const ry = Math.sin(a) * d.r * Math.min(W, H) * 0.46 * 0.45 + d.y * 60;
    ctx.globalAlpha = d.al;
    ctx.fillStyle = '#cfe0f5';
    ctx.fillRect(cx0 + rx, cy0 + ry, d.s, d.s);
  }
  ctx.globalAlpha = 1;
}

// LABEL_BREATHE_V1：星座团标签不再全场常显。同一时刻只浮出一小把，
// 各自随机地亮起→停留→淡出→歇一会儿，像星星被点到才亮；鼠标指向哪个团就临时把它的名字点亮。
function labelCountAtOnce() {
  const n = G.groups.length;
  if (n <= 3) return n;
  return clamp(Math.round(n / 3.2), 3, 6);
}
function labelPulse(now) {
  const target = labelCountAtOnce();
  let active = 0;
  const resting = [];
  for (const g of G.groups) {
    let L = g._lab;
    if (!L) { L = g._lab = { a: 0, mode: 'rest', until: now + 600 + Math.random() * 1600 }; }
    if (L.mode === 'in') {
      L.a += 0.055;
      if (L.a >= 1) { L.a = 1; L.mode = 'hold'; L.until = now + 1500 + Math.random() * 2600; }
    } else if (L.mode === 'hold') {
      if (now >= L.until) L.mode = 'out';
    } else if (L.mode === 'out') {
      L.a -= 0.045;
      if (L.a <= 0) { L.a = 0; L.mode = 'rest'; L.until = now + 500 + Math.random() * 2200; }
    }
    if (L.a > 0.001) active += 1;
    else if (L.mode === 'rest' && now >= L.until) {
      // 只让"看得见"的团参与浮现：投影落在视野内，别在屏幕外白白亮一次
      const p = g._pp;
      if (p && p.x > 40 && p.x < W - 40 && p.y > 60 && p.y < H - 90) resting.push(g);
    }
  }
  let room = target - active;
  const lit = [];
  for (const g of G.groups) if (g._lab.a > 0.001 && g._pp) lit.push(g._pp);
  while (room > 0 && resting.length > 0) {
    // 随机抓几个候选，挑离已亮标签最远的那个，避免几个名字挤在一起
    let pick = 0, best = -1e9;
    const probe = Math.min(3, resting.length);
    for (let k = 0; k < probe; k += 1) {
      const i = Math.floor(Math.random() * resting.length);
      const q = resting[i]._pp;
      let d = 900;
      for (const s of lit) d = Math.min(d, Math.hypot(q.x - s.x, q.y - s.y));
      const score = d + Math.random() * 120;
      if (score > best) { best = score; pick = i; }
    }
    const g = resting.splice(pick, 1)[0];
    g._lab.mode = 'in';
    g._lab.until = now;
    if (g._pp) lit.push(g._pp);
    room -= 1;
  }
}

function render() {
  const t = G.t += 1;
  // CLEAR_V1：每帧必须先清屏，否则光晕会累积成拖尾
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#04060c';
  ctx.fillRect(0, 0, W, H);
  background(t);

  // GROUPLAYER_V1：星座团的光晕；名字改成"随机浮现"，不再全场铺满
  const labelSeeds = [];
  {
    const grpPos = G.groups.map((g, gi) => {
      const mine = G.nodes.filter((n) => n.group === gi);
      let ax = 0, ay = 0, az = 0;
      for (const n of mine) { ax += n.x; ay += n.y; az += n.z; }
      const k = mine.length || 1;
      return { g, gi, p: project(ax / k, ay / k, az / k), cnt: mine.length };
    });
    for (const it of grpPos) it.g._pp = it.p;
    labelPulse(performance.now());
    for (const { g, p, cnt } of grpPos) {
      const rr = Math.max(28, g.spread * 2.2 * p.s * G.zoom);
      const L = g._lab || { a: 0 };
      const near = G.mx != null && Math.hypot(G.mx - p.x, G.my - p.y) < rr * 1.35;
      const labA = near ? 1 : L.a;
      const grd = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rr);
      grd.addColorStop(0, g.color + '44');
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = .17 + .09 * labA; ctx.fillStyle = grd;
      ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 6.283); ctx.fill();
      g._sx = p.x; g._sy = p.y; g._sr = rr;
      if (labA > .03 && p.x > -60 && p.x < W + 60 && p.y > -40 && p.y < H + 20) labelSeeds.push({ g, p, rr, cnt, a: labA, pri: (near ? 2 : 0) + labA + cnt / 400 });
    }
    ctx.globalAlpha = 1;
    if (labelSeeds.length) {
      labelSeeds.sort((x, y) => y.pri - x.pri);
      const boxes = [];
      ctx.font = '11.5px "Microsoft YaHei",sans-serif'; ctx.textAlign = 'center';
      for (const s of labelSeeds) {
        const txt = s.g.label + ' · ' + s.cnt;
        const tw = ctx.measureText(txt).width;
        const ly0 = s.p.y - s.rr * 0.55 - 6;
        // 位置被占了就上下挪一格，而不是直接丢掉这个标签
        let ly = null, box = null;
        for (const dy of [0, -15, 15, -30, 30, -45, 45]) {
          const cand = ly0 + dy;
          if (cand < 30 || cand > H - 96) continue;
          const b = { x1: s.p.x - tw / 2 - 8, x2: s.p.x + tw / 2 + 8, y1: cand - 13, y2: cand + 5 };
          let clash = false;
          for (const o of boxes) {
            if (!(b.x2 < o.x1 || b.x1 > o.x2 || b.y2 < o.y1 || b.y1 > o.y2)) { clash = true; break; }
          }
          if (!clash) { ly = cand; box = b; break; }
        }
        if (ly == null) continue;
        boxes.push(box);
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,.9)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1;
        ctx.globalAlpha = .68 * s.a; ctx.fillStyle = '#a9c3df';
        ctx.fillText(txt, s.p.x, ly);
        ctx.restore();
      }
      ctx.textAlign = 'left'; ctx.globalAlpha = 1;
    }
    for (const { g } of grpPos) { if (g._lab) g._labelShown = g._lab.a > .5; }
  }
  // TRUE3D_V1：不再贴二维底图
  // 中心 → 各团的主干（很淡，示意它们都长在同一个主体上）
  const coreHook = project(0, 0, 0);
  // NO_SPOKE：不画中心到团的辐条
  ctx.globalAlpha = 1;

  // 双核：她和主人两颗互相绕转的核（借鉴 MemoryConstellations 的 binary core）
  const orbitA = t * 0.0012;
  const sep = 30;
  const coreA = project(Math.cos(orbitA) * sep, Math.sin(orbitA) * sep * 0.35, Math.sin(orbitA) * sep);
  const coreB = project(-Math.cos(orbitA) * sep, -Math.sin(orbitA) * sep * 0.35, -Math.sin(orbitA) * sep);
  const pulse = 1 + Math.sin(t / 900) * .05;
  const drawCore = (p, color, label, ringColor) => {
    const R = Math.min(46, 26 * p.s * Math.max(0.8, Math.min(1.6, G.zoom)) * pulse);
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
    g.addColorStop(0, color); g.addColorStop(.45, ringColor); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, 6.283); ctx.fill();
    // NO_LABEL：核不写字，鼠标指到才显示
    ctx.globalAlpha = .30; ctx.strokeStyle = ringColor; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(p.x, p.y, R * 1.18, R * 0.64, 0, 0, 6.283); ctx.stroke();
    ctx.globalAlpha = 1;
  };
  drawCore(coreA, 'rgba(150,215,245,.95)', ${nameJs}, 'rgba(90,150,220,.35)');
  drawCore(coreB, 'rgba(235,200,150,.85)', '主人', 'rgba(200,150,90,.32)');
  const core = { x: (coreA.x + coreB.x) / 2, y: (coreA.y + coreB.y) / 2 };
  ctx.globalAlpha = 1;

  const projs = visibleNodes().map((n) => ({ n, p: project(n.x, n.y, n.z) }));
  projs.sort((a, b) => b.p.z - a.p.z);
  const idxMap = new Map(projs.map((o, i) => [o.n.idx, i]));
  G.lastProjs = projs;
  const coreP = project(0, 0, 0);
  for (const e of G.edges) {
    if (!e.same) continue;   // CLUSTER_BACK_V1：只画团内连线
    const A = projs[idxMap.get(e.a)], B = projs[idxMap.get(e.b)];
    if (!A || !B) continue;
    const a = clamp((A.p.s + B.p.s) / 2, .2, 1.4);
    if (e.same) {
      if (G.zoom < 1) continue; // CLEAN_V2 远看不要线
      ctx.globalAlpha = (.06 + e.w * .16) * a;
      ctx.strokeStyle = 'rgba(130,190,255,1)';
      ctx.lineWidth = .6 + e.w * 1.0;
      ctx.setLineDash([5, 9]);
      ctx.lineDashOffset = -(t * .7 + e.w * 40) % 14;
      ctx.beginPath(); ctx.moveTo(A.p.x, A.p.y); ctx.lineTo(B.p.x, B.p.y); ctx.stroke();
      ctx.setLineDash([]);
    } else {
      if (G.zoom < 1.6) continue; // GALAXY_SPIRAL 远看不要长线
      // 团间纤维束：缓慢摆动的弧形（像神经束），叠三层描边 + 几颗大小不一的光点
      const mx = (A.p.x + B.p.x) / 2, my = (A.p.y + B.p.y) / 2;
      const dx = B.p.x - A.p.x, dy = B.p.y - A.p.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const seed = (e.w * 9.7) % 6.283;
      const sway = Math.sin(t * .0045 + seed) * (14 + len * .06);
      const toCore = .22 + .10 * Math.sin(t * .003 + seed);
      const cx = mx + (coreP.x - mx) * toCore + nx * sway;
      const cy = my + (coreP.y - my) * toCore + ny * sway;
      const path = () => { ctx.beginPath(); ctx.moveTo(A.p.x, A.p.y); ctx.quadraticCurveTo(cx, cy, B.p.x, B.p.y); };
      ctx.lineCap = 'round';
      // 外层柔光
      ctx.globalAlpha = (.02 + e.w * .05) * a; ctx.strokeStyle = 'rgba(150,195,245,1)';
      ctx.lineWidth = 3.2 + e.w * 2.6; path(); ctx.stroke();
      // 中层
      ctx.globalAlpha = (.05 + e.w * .10) * a; ctx.strokeStyle = 'rgba(175,210,248,1)';
      ctx.lineWidth = 1.3 + e.w * 1.2; path(); ctx.stroke();
      // 内芯（很细、偏白）
      ctx.globalAlpha = (.10 + e.w * .14) * a; ctx.strokeStyle = 'rgba(225,240,255,1)';
      ctx.lineWidth = .55; path(); ctx.stroke();
      // 沿束流动的几颗光点，大小/亮度各自不同
      for (let k = 0; k < 1; k += 1) { // CLEAN_V2 每束只留一颗流光
        const speed = .0009 + k * .0007 + e.w * .0004;
        const ph = ((t * speed + k * .33 + e.w) % 1);
        const q = 1 - ph;
        const px = q * q * A.p.x + 2 * q * ph * cx + ph * ph * B.p.x;
        const py = q * q * A.p.y + 2 * q * ph * cy + ph * ph * B.p.y;
        const blink = .45 + .55 * Math.abs(Math.sin(t * .03 + k + seed));
        ctx.globalAlpha = blink * a * .8;
        ctx.fillStyle = 'rgba(235,245,255,0.95)';
        ctx.beginPath(); ctx.arc(px, py, 1 + k * .45 + e.w, 0, 6.283); ctx.fill();
        ctx.globalAlpha = blink * a * .30;
        ctx.beginPath(); ctx.arc(px, py, 3.5 + e.w * 3, 0, 6.283); ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;

  // GLOW_STAR_V1：只给「鼠标指着的那颗星」连出它的关系线
  if (G.hover && G.hover._sx != null) {
    const hv = G.hover;
    const idxOf = new Map(projs.map((o) => [o.n, o]));
    for (const e of G.edges) {
      const a = G.nodes[e.a], b = G.nodes[e.b];
      if (a !== hv && b !== hv) continue;
      const oa = idxOf.get(a), ob = idxOf.get(b);
      if (!oa || !ob) continue;
      ctx.globalAlpha = .55;
      ctx.strokeStyle = 'rgba(190,225,255,1)';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3, 5]);
      ctx.beginPath(); ctx.moveTo(oa.p.x, oa.p.y); ctx.lineTo(ob.p.x, ob.p.y); ctx.stroke();
      ctx.setLineDash([]);
    }
    // 悬停星加一圈光斑
    ctx.globalAlpha = .28;
    ctx.fillStyle = 'rgba(200,230,255,1)';
    ctx.beginPath(); ctx.arc(hv._sx, hv._sy, 9, 0, 6.283); ctx.fill();
  }

  // SPRITE_V1：铺一层星系尘埃（离屏光点，画得像真正的星）
  if (!G.sprite) {
    const sp = document.createElement('canvas');
    sp.width = sp.height = 16;
    const sc = sp.getContext('2d');
    const sg = sc.createRadialGradient(8, 8, 0, 8, 8, 8);
    sg.addColorStop(0, 'rgba(255,255,255,1)');
    sg.addColorStop(0.35, 'rgba(205,225,250,0.55)');
    sg.addColorStop(1, 'rgba(160,190,235,0)');
    sc.fillStyle = sg;
    sc.fillRect(0, 0, 16, 16);
    G.sprite = sp;
  }
  if (G.deco) {
    for (const d of G.deco) {
      const dp = project(d.x, d.y, d.z);
      const size = Math.max(0.8, d.s * 1.25 * clamp(dp.s * 1.3, 0.5, 1.8)); // 近大远小
      ctx.globalAlpha = clamp(d.a * 0.55 * clamp(dp.s * 1.2, 0.4, 1.4), 0.02, 0.30);
      ctx.drawImage(G.sprite, dp.x - size / 2, dp.y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
  }

  for (const o of projs) {
    const n = o.n, p = o.p, color = SCOPE[n.scope] || '#9fc0f5';
    // TRUE3D_V1：直接用 project() 的三维投影
    const base = Math.min(2.4, (0.7 + n.importance * 1.5 + n.retention * 0.9) * Math.max(0.6, Math.min(1.0, p.s))); // 星星是"点"，不随缩放变大
    const alpha = clamp(.55 + n.retention * .45, .35, 1) * clamp(p.s * 1.2, .35, 1);
    if (G.zoom < .45) {
      ctx.globalAlpha = alpha * .9; ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(.9, base * .5), 0, 6.283); ctx.fill();
      n._sx = p.x; n._sy = p.y; continue;
    }
    const glowR = base * (n.importance > .62 ? 3.0 : 2.0);
    const grd = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowR);
    grd.addColorStop(0, color); grd.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = .16 + n.importance * .32; ctx.fillStyle = grd;
    ctx.beginPath(); ctx.arc(p.x, p.y, glowR, 0, 6.283); ctx.fill();
    // 闪烁：每颗星自己的相位/频率；亮星闪得慢一点、幅度小一点，像真的星空
    const twinklePhase = (hash(n.id + 'tw') % 628) / 100;
    const twinkleSpeed = .0016 + (hash(n.id + 'sp') % 100) / 100 * .0030;
    const twinkle = .72 + .28 * Math.sin(t * twinkleSpeed + twinklePhase);
    const aStar = alpha * twinkle * clamp(0.35 + n.clarity * 0.9, 0.2, 1.2);
    star(p.x, p.y, Math.max(1.5, base) * (0.94 + 0.10 * twinkle), n.pts, n.spin + t * .003, color, aStar);
    // 亮星：一条短十字星芒，随闪烁忽明忽暗
    if (n.importance > .55 && G.zoom > .6) {
      const flare = base * (2.2 + 1.6 * twinkle);
      ctx.globalAlpha = .18 * twinkle * alpha * clamp(p.s, .3, 1.4);
      ctx.strokeStyle = color; ctx.lineWidth = .7;
      ctx.beginPath();
      ctx.moveTo(p.x - flare, p.y); ctx.lineTo(p.x + flare, p.y);
      ctx.moveTo(p.x, p.y - flare); ctx.lineTo(p.x, p.y + flare);
      ctx.stroke();
    }
    if (n.importance > .62) {
      ctx.globalAlpha = .26 * alpha; ctx.strokeStyle = color; ctx.lineWidth = .8;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, base * 2.5, base * 1.0, n.spin * .3, 0, 6.283); ctx.stroke();
    }
    n._sx = p.x; n._sy = p.y;
    // GLOW_STAR_V1：文字只在悬停时显示
  }
  // CORE_V1：中间两颗常亮的核（主人 / 伙伴），始终最亮
  for (const n of G.nodes) {
    if (!n.coreType || n._sx == null) continue;
    const p2 = { x: n._sx, y: n._sy };
    const pulse = 0.85 + 0.15 * Math.sin(t * 0.006);
    const col = n.coreType === 'owner' ? '#ffe6a8' : '#bfe0ff';
    const R2 = 46 * pulse;
    const g2 = ctx.createRadialGradient(p2.x, p2.y, 0, p2.x, p2.y, R2);
    g2.addColorStop(0, 'rgba(255,255,255,0.95)');
    g2.addColorStop(0.25, col);
    g2.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = g2;
    ctx.beginPath(); ctx.arc(p2.x, p2.y, R2, 0, 6.283); ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(p2.x - R2 * 1.6, p2.y); ctx.lineTo(p2.x + R2 * 1.6, p2.y);
    ctx.moveTo(p2.x, p2.y - R2 * 1.6); ctx.lineTo(p2.x, p2.y + R2 * 1.6);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  requestAnimationFrame(render);
}

let cvMouseX = 0, cvMouseY = 0;
cv.addEventListener('mousemove', (e) => { cvMouseX = e.clientX; cvMouseY = e.clientY; G.mx = e.clientX; G.my = e.clientY; });
cv.addEventListener('mouseleave', () => { G.mx = null; G.my = null; });
let drag = null;
cv.addEventListener('mousedown', (e) => {
  drag = (e.button === 2 || e.shiftKey)
    ? { mode: 'pan', x: e.clientX, y: e.clientY, px: G.panX, py: G.panY }
    : { mode: 'rot', x: e.clientX, y: e.clientY, ry: G.rotY, rx: G.rotX };
  cv.classList.add('drag');
});
addEventListener('mousemove', (e) => {
  G.mx = e.clientX; G.my = e.clientY; G.mT = performance.now();
  if (drag) {
    if (drag.mode === 'pan') { G.panX = drag.px + (e.clientX - drag.x); G.panY = drag.py + (e.clientY - drag.y); }
    else { G.rotY = drag.ry + (e.clientX - drag.x) * .006; G.rotX = clamp(drag.rx + (e.clientY - drag.y) * .005, -1.3, 1.3); G.autoRot = false; }
    return;
  }
  let best = null, bd = 18;
  for (const n of G.nodes) {
    if (n._sx == null) continue;
    const d = Math.hypot(e.clientX - n._sx, e.clientY - n._sy);
    if (d < bd) { bd = d; best = n; }
  }
  G.hover = best;
  const tip = document.getElementById('tip');
  if (!best) { tip.style.display = 'none'; cv.style.cursor = 'grab'; return; }
  cv.style.cursor = 'pointer'; tip.style.display = 'block';
  tip.style.left = (e.clientX + 14) + 'px'; tip.style.top = (e.clientY + 12) + 'px';
  tip.textContent = (best.subject ? best.subject + ' · ' : '') + best.content.slice(0, 110);
});
addEventListener('mouseup', () => { drag = null; cv.classList.remove('drag'); });
addEventListener('mouseleave', () => { G.mx = null; G.my = null; });
cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  const f = e.deltaY > 0 ? .92 : 1.08;
  const wx = e.clientX - (W / 2 + G.panX), wy = e.clientY - (H / 2 + G.panY);
  G.zoom = clamp(G.zoom * f, .25, 6);
  G.panX -= wx * (f - 1); G.panY -= wy * (f - 1);
}, { passive: false });
cv.addEventListener('dblclick', () => { G.zoom = 1; G.panX = 0; G.panY = 0; G.rotY = .6; G.rotX = -.42; G.autoRot = true; });
function openEntity(g, scope) {
  const panel = document.getElementById('panel');
  panel.style.display = 'block';
  panel.querySelector('h2').textContent = (SCOPE_NAME[scope] || scope) + ' · ' + g.label;
  panel.querySelector('.body').innerHTML = '<div class="field"><b>正在读三栏…</b></div>';
  panel.querySelector('.meta').textContent = '';
  fetch('/api/starmap/entities?token=' + encodeURIComponent(TOKEN) + '&scope=' + encodeURIComponent(scope) + '&name=' + encodeURIComponent(g.label))
    .then((r) => r.json())
    .then((d) => {
      if (!d.ok || !d.entity) { panel.querySelector('.body').innerHTML = '<div class="field"><div>（还没有这个星座的资料）</div></div>'; return; }
      const e = d.entity;
      panel.querySelector('.body').innerHTML =
        '<div class="field"><b>事实</b><div>' + (e.facts || '（还没有）') + '</div></div>' +
        '<div class="field"><b>最近动态</b><div>' + (e.current_status || '（最近没什么）') + '</div></div>' +
        '<div class="field"><b>我的判断</b><div>' + (e.judgment || '（她还没写过）') + '</div></div>';
      panel.querySelector('.meta').textContent = '共 ' + (e.fact_count || 0) + ' 条事实 · 更新于 ' + new Date(e.updated_at || Date.now()).toLocaleString('zh-CN', { hour12: false });
    })
    .catch(() => { panel.querySelector('.body').innerHTML = '<div class="field"><div>读取失败</div></div>'; });
}

cv.addEventListener('click', () => {
  const n = G.hover, panel = document.getElementById('panel');
  if (!n) {
    // 没点中星：看是不是点到了某个星座团的晕
    let hitGroup = null, bestD = 1e9;
    for (const g of G.groups) {
      if (g._sx == null) continue;
      const dist = Math.hypot(cvMouseX - g._sx, cvMouseY - g._sy);
      if (dist < (g._sr || 40) && dist < bestD) { bestD = dist; hitGroup = g; }
    }
    if (hitGroup) { openEntity(hitGroup, hitGroup.scope); return; }
    panel.style.display = 'none';
    return;
  }
  panel.style.display = 'block';
  panel.querySelector('h2').textContent = (SCOPE_NAME[n.scope] || n.scope) + (n.persons.length ? ' · ' + n.persons.join('、') : '');
  panel.querySelector('.body').textContent = n.content;
  panel.querySelector('.meta').innerHTML = '重要度 ' + Math.round(n.importance * 100) + ' · 保持率 ' + Math.round(n.retention * 100) + '%<br>实体：' + (n.entities.slice(0, 5).join('、') || '—') + '<br>星形：' + n.pts + ' 芒 · 所属团：' + G.groups[n.group].label;
});
document.getElementById('pclose').onclick = () => { document.getElementById('panel').style.display = 'none'; };
function setCutByPercent(pct) {
  const span = G.tsMax - G.tsMin;
  if (!span) return;
  G.tsCut = G.tsMin + span * (pct / 100);
  updateTimeLabel();
}
function initTimebar() {
  computeTimeRange();
  const range = document.getElementById('tbRange');
  const play = document.getElementById('tbPlay');
  if (!range || !play) return;
  range.addEventListener('input', () => {
    G.playing = false; play.textContent = '▶';
    setCutByPercent(Number(range.value));
  });
  play.addEventListener('click', () => {
    G.playing = !G.playing;
    play.textContent = G.playing ? '⏸' : '▶';
    if (G.playing && G.tsCut >= G.tsMax) setCutByPercent(0);
  });
  setInterval(() => {
    if (!G.playing) return;
    const span = G.tsMax - G.tsMin;
    if (!span) return;
    G.tsCut += span / 90;
    if (G.tsCut >= G.tsMax) { G.tsCut = G.tsMax; G.playing = false; play.textContent = '▶'; }
    range.value = String(Math.round(((G.tsCut - G.tsMin) / span) * 100));
    updateTimeLabel();
  }, 1200);
}
function saveWallpaper() {
  const projs = G.lastProjs || [];
  const out = document.createElement('canvas');
  out.width = 1080; out.height = 1920;
  const c2 = out.getContext('2d');
  const bg = c2.createLinearGradient(0, 0, 0, 1920);
  bg.addColorStop(0, '#070c14'); bg.addColorStop(.55, '#0a1220'); bg.addColorStop(1, '#05080e');
  c2.fillStyle = bg; c2.fillRect(0, 0, 1080, 1920);
  const rg = c2.createRadialGradient(540, 860, 0, 540, 860, 760);
  rg.addColorStop(0, 'rgba(60,110,170,.22)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
  c2.fillStyle = rg; c2.beginPath(); c2.arc(540, 860, 760, 0, 6.283); c2.fill();
  const s = Math.min(1080 / Math.max(1, W), 1920 / Math.max(1, H)) * 0.86;
  const ox = 540 - (W / 2) * s, oy = 900 - (H / 2) * s;
  for (const { n, p } of projs) {
    const x = p.x * s + ox, y = p.y * s + oy;
    const r = Math.max(2, (2.2 + n.importance * 3.4) * s * 1.2);
    const col = SCOPE[n.scope] || '#8fb8e6';
    const grd = c2.createRadialGradient(x, y, 0, x, y, r * 4);
    grd.addColorStop(0, col); grd.addColorStop(1, 'rgba(0,0,0,0)');
    c2.globalAlpha = .55; c2.fillStyle = grd;
    c2.beginPath(); c2.arc(x, y, r * 4, 0, 6.283); c2.fill();
    c2.globalAlpha = .95; c2.fillStyle = col;
    c2.beginPath(); c2.arc(x, y, r, 0, 6.283); c2.fill();
  }
  c2.globalAlpha = 1;
  c2.fillStyle = 'rgba(220,235,250,.92)';
  c2.font = 'bold 46px "Microsoft YaHei",sans-serif'; c2.textAlign = 'center';
  c2.fillText('记 忆 星 图', 540, 150);
  c2.font = '22px "Microsoft YaHei",sans-serif';
  c2.fillStyle = 'rgba(150,190,230,.75)';
  c2.fillText(G.tsCut >= G.tsMax ? '全部记忆' : ('到 ' + fmtDate(G.tsCut) + ' 为止'), 540, 196);
  c2.font = '18px "Microsoft YaHei",sans-serif';
  c2.fillStyle = 'rgba(120,160,200,.6)';
  c2.fillText(${nameJs} + ' · ' + projs.length + ' 颗星', 540, 1790);
  const a = document.createElement('a');
  a.download = '记忆星图-' + new Date().toISOString().slice(0, 10) + '.png';
  a.href = out.toDataURL('image/png');
  a.click();
}
document.getElementById('btnWall').onclick = saveWallpaper;
document.getElementById('btnAge').onclick = (e) => {
  G.ageMode = !G.ageMode;
  e.target.classList.toggle('on', G.ageMode);
  if (G.ageMode) applyAgeLayout();
  else if (G.lastData) build(G.lastData);
};
document.getElementById('btnRot').onclick = (e) => { G.autoRot = !G.autoRot; e.target.classList.toggle('on', G.autoRot); };
document.getElementById('btnReset').onclick = () => { G.zoom = 1; G.panX = 0; G.panY = 0; G.rotY = .6; G.rotX = -.18; };
addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); G.paused = !G.paused; } });

function hideLoader(note) {
  const el = document.getElementById('loader');
  if (!el || el.classList.contains('done')) return;
  if (note) { const s = document.getElementById('loaderSub'); if (s) s.textContent = note; }
  el.classList.add('done');
}
setTimeout(() => hideLoader('还在算位置，先看能得到的那部分'), 9000);
function load() {
  // 载入完成后初始化时间轴（ts 要等节点建好才有）
  fetch('/api/starmap/view?token=' + encodeURIComponent(TOKEN))
    .then((r) => r.json())
    .then((d) => { if (!d.ok) throw new Error(d.error || 'bad'); build(d); hideLoader(); G.lastData = d; { const sb = document.getElementById('sub'); if (sb) sb.textContent = G.groups.length + ' 个星座团 · ' + G.nodes.length + ' 颗记忆'; } updateTemperature(); initTimebar(); })
    .catch((err) => { document.getElementById('sub').textContent = '读不到记忆库：' + err.message; });
}
load(); setInterval(load, 60000); requestAnimationFrame(render);
</script>
</body></html>`;
}
