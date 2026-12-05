// 记忆星图面板（实时版）：由桥接控制台在 /starmap 提供，数据走 /api/starmap/view。
// 单独放一个文件是因为它只是一段 HTML，不该混进 bridge.js 的业务逻辑里。
export function starmapPageHtml({ nameHtml = '伙伴' } = {}) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>记忆星图 · ${nameHtml}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; background:#0f1216; color:#e6e9ee; font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif; }
  header { padding:20px 26px 10px; border-bottom:1px solid #1e242c; display:flex; align-items:baseline; gap:14px; flex-wrap:wrap; }
  h1 { margin:0; font-size:19px; font-weight:600; letter-spacing:.4px; }
  .sub { color:#8b95a3; font-size:12.5px; }
  .dot { width:7px; height:7px; border-radius:50%; background:#4caf72; display:inline-block; margin-right:6px; }
  .wrap { padding:16px 26px 60px; max-width:1240px; }
  .cards { display:flex; gap:12px; flex-wrap:wrap; margin:8px 0 16px; }
  .card { background:#151a21; border:1px solid #222a34; border-radius:10px; padding:11px 15px; min-width:110px; }
  .card b { display:block; font-size:19px; color:#7cc4ff; font-weight:600; }
  .card span { color:#8b95a3; font-size:12px; }
  .bar { display:flex; gap:10px; align-items:center; margin-bottom:14px; flex-wrap:wrap; }
  input[type=search] { flex:1; min-width:220px; background:#12171d; border:1px solid #263040; color:#e6e9ee; border-radius:8px; padding:9px 12px; outline:none; }
  input[type=search]:focus { border-color:#3b6ea5; }
  button { background:#1b2430; color:#cfe1f5; border:1px solid #2b3a4d; border-radius:8px; padding:8px 14px; cursor:pointer; }
  button.on { background:#23405f; border-color:#3b6ea5; color:#fff; }
  .list { display:flex; flex-direction:column; gap:8px; }
  .item { background:#141a21; border:1px solid #202934; border-radius:10px; padding:11px 14px; }
  .meta { color:#7b8797; font-size:12px; margin-bottom:4px; display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
  .badge { border:1px solid #2c3a4b; border-radius:999px; padding:1px 8px; font-size:11.5px; color:#9fb3c9; }
  .badge.owner { border-color:#3f6b4a; color:#8fd7a5; }
  .badge.friend { border-color:#4a5a7a; color:#9fc0f5; }
  .badge.group { border-color:#6b5a3f; color:#e7c390; }
  .imp { color:#ffd479; letter-spacing:1px; }
  .text { white-space:pre-wrap; word-break:break-word; }
  .empty { color:#6f7a89; padding:20px 0; }
</style></head>
<body>
<header>
  <h1>记忆星图</h1>
  <span class="sub"><span class="dot" id="live"></span><span id="status">连接中…</span></span>
</header>
<div class="wrap">
  <div class="cards" id="cards"></div>
  <div class="bar">
    <input id="q" type="search" placeholder="搜一句话：看海 / 上课 / 说话短一点 …"/>
    <button id="tabMem" class="on">事实</button>
    <button id="tabMsg">原话</button>
    <button id="refresh">立即刷新</button>
  </div>
  <div id="list" class="list"></div>
</div>
<script>
var MEMS = [], MSGS = [], tab = 'mem';
var token = new URLSearchParams(location.search).get('token') || '';
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]; }); }
function fmt(ts) { return new Date(ts).toLocaleString('zh-CN', { hour12: false }); }
function stars(n) { n = Math.max(1, Math.min(4, n || 1)); return new Array(n + 1).join('★'); }
var SCOPE = { owner:'主人', friend:'朋友', group:'群', self:'她自己' };

function render() {
  var q = document.getElementById('q').value.trim().toLowerCase();
  var src = tab === 'mem' ? MEMS : MSGS;
  var hit = src.filter(function (x) {
    if (!q) return true;
    var s = tab === 'mem' ? (x.content + ' ' + (x.subject || '')) : x.text;
    return String(s).toLowerCase().indexOf(q) >= 0;
  });
  var list = document.getElementById('list');
  if (!hit.length) { list.innerHTML = '<div class="empty">没有匹配的记录</div>'; return; }
  list.innerHTML = hit.map(function (x) {
    if (tab === 'mem') {
      return '<div class="item"><div class="meta">'
        + '<span class="badge ' + esc(x.scope) + '">' + esc(SCOPE[x.scope] || x.scope) + '</span>'
        + (x.subject ? '<span>' + esc(x.subject) + '</span>' : '')
        + '<span class="imp">' + stars(x.importance) + '</span>'
        + '<span>' + fmt(x.ts) + '</span>'
        + (x.last_hit_at ? '<span>想起来过 ' + fmt(x.last_hit_at) + '</span>' : '')
        + '</div><div class="text">' + esc(x.content) + '</div></div>';
    }
    return '<div class="item"><div class="meta">'
      + '<span class="badge ' + esc(x.scope) + '">' + esc(SCOPE[x.scope] || x.scope) + '</span>'
      + '<span>' + esc(x.sender_name || '') + '</span>'
      + '<span>' + fmt(x.ts) + '</span>'
      + '</div><div class="text">' + esc(x.text) + '</div></div>';
  }).join('');
}

function paint(data) {
  MEMS = data.memories || []; MSGS = data.messages || [];
  var st = data.stats || {};
  document.getElementById('cards').innerHTML =
    card(st.memories, '事实') + card(st.messages, '原话') +
    card(MEMS.filter(function (m) { return m.scope === 'owner'; }).length, '关于主人') +
    card(MEMS.filter(function (m) { return m.scope === 'group'; }).length, '群里的');
  document.getElementById('status').textContent = '实时 · 上次刷新 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '（每 10 秒自动）';
  render();
}
function card(v, label) { return '<div class="card"><b>' + (v == null ? 0 : v) + '</b><span>' + label + '</span></div>'; }

function load() {
  fetch('/api/starmap/view?token=' + encodeURIComponent(token))
    .then(function (r) { return r.json(); })
    .then(function (d) { if (d.ok) paint(d); else { document.getElementById('status').textContent = '读取失败：' + (d.error || ''); } })
    .catch(function (e) { document.getElementById('status').textContent = '连不上桥接：' + e.message; });
}

document.getElementById('q').addEventListener('input', render);
document.getElementById('tabMem').addEventListener('click', function () { tab = 'mem'; toggle(); });
document.getElementById('tabMsg').addEventListener('click', function () { tab = 'msg'; toggle(); });
document.getElementById('refresh').addEventListener('click', load);
function toggle() {
  document.getElementById('tabMem').classList.toggle('on', tab === 'mem');
  document.getElementById('tabMsg').classList.toggle('on', tab === 'msg');
  render();
}
load();
setInterval(load, 10000);
</script>
</body></html>`;
}
