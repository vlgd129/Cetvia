#!/usr/bin/env node
// 抖音私信直连（走小鲸自己的浏览器，不经过插件的自动回复）
// 用法：
//   node douyin-im.mjs open                 打开/聚焦私信弹层
//   node douyin-im.mjs read [--to 爸]       读会话列表或某个会话最近消息
//   node douyin-im.mjs send --to 爸 --text "..."  发一条（默认预检，--go 才真发）
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

const EDGE = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean)
  .map(dir => path.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(file => fs.existsSync(file));
const prof = process.env.CETVIA_DOUYIN_PROFILE;
if (!EDGE || !prof || !process.env.CETVIA_ABILITY_STATE || !process.env.CETVIA_ABILITY_WORKSPACE) {
  throw Error('抖音浏览器或 Cetvia 数据目录未配置。');
}
const IM_URL = 'https://www.douyin.com/user/self';
const PORT_FILE = prof + '/cdp-port.txt';
const TARGET_FILE = prof + '/cetvia-im-target.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argv = process.argv.slice(2);
const cmd = argv[0] || 'open';
const go = argv.includes('--go');
const argOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };

function readPort() {
  try {
    const port = Number(fs.readFileSync(PORT_FILE, 'utf8').trim());
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0;
  } catch { return 0; }
}
async function alive(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) });
    return response.ok && isLocalDebugger((await response.json())?.webSocketDebuggerUrl, port, 'browser');
  } catch { return false; }
}
function isLocalDebugger(address, port, type) {
  try {
    const url = new URL(address);
    return url.protocol === 'ws:' && !url.username && !url.password &&
      ['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port) === port &&
      url.pathname.startsWith('/devtools/' + type + '/');
  } catch { return false; }
}
async function ensureBrowserPort() {
  const running = readPort();
  if (running && await alive(running)) return running;
  const ownPort = 9605;
  fs.mkdirSync(prof, { recursive: true });
  const child = spawn(EDGE, ['--user-data-dir=' + prof, '--no-first-run', '--disable-gpu', '--headless=new', '--window-size=1280,900',
    '--remote-debugging-port=' + ownPort, '--app=about:blank'], { stdio: 'ignore', detached: true, windowsHide: true });
  let launchError;
  child.once('error', (error) => { launchError = error; });
  child.unref();
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await sleep(400);
    if (launchError) throw launchError;
    const shared = readPort();
    if (shared && await alive(shared)) return shared;
    if (await alive(ownPort)) {
      fs.writeFileSync(PORT_FILE, String(ownPort), 'utf8');
      return ownPort;
    }
  }
  throw new Error('抖音私信浏览器启动超时');
}

async function ensureImTarget(port) {
  const endpoint = 'http://127.0.0.1:' + port;
  let previous;
  try { previous = JSON.parse(fs.readFileSync(TARGET_FILE, 'utf8')); } catch {}
  if (previous?.port === port && typeof previous.id === 'string') {
    const response = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(5000) });
    const list = response.ok ? await response.json() : [];
    const previousPage = list.find((target) => target.type === 'page' && target.id === previous.id);
    if (isLocalDebugger(previousPage?.webSocketDebuggerUrl, port, 'page')) return previousPage;
  }
  const response = await fetch(endpoint + '/json/new?' + encodeURIComponent(IM_URL), { method: 'PUT', signal: AbortSignal.timeout(5000) });
  const target = response.ok ? await response.json() : null;
  if (typeof target?.id !== 'string' || !isLocalDebugger(target.webSocketDebuggerUrl, port, 'page')) {
    throw new Error('抖音私信浏览器无法打开专用标签页');
  }
  fs.writeFileSync(TARGET_FILE, JSON.stringify({ port, id: target.id }), 'utf8');
  return target;
}

const port = await ensureBrowserPort();
if (cmd === 'read' && argOf('--to')) {
  try {
    const { readDouyinInbox } = await import('./douyin-inbox.mjs');
    console.log(JSON.stringify(await readDouyinInbox(port, prof, argOf('--to').trim())));
  } catch (error) { console.log(JSON.stringify({ ok: false, error: error.message })); }
  process.exit(0);
}
const page = await ensureImTarget(port);
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pend.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
await new Promise((r) => ws.addEventListener('open', r));
await send('Page.enable');
// FOCUS_V1：无头/后台窗口里不打开焦点模拟，CDP 点击会被页面当无效丢掉
try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
try { await send('Page.bringToFront'); } catch {}
const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
const clickAt = async (box) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await sleep(150);
  for (const t of ['mousePressed', 'mouseReleased']) { await send('Input.dispatchMouseEvent', { type: t, x: box.x, y: box.y, button: 'left', clickCount: 1 }); await sleep(120); }
};

async function ensureIm() {
  // IM_NAV_SELF_V1：视频页右上角那个「消息」点了不开弹层，必须先回到个人页再点
  try {
    const href = await ev('location.href');
    if (!String(href).includes('/user/self')) {
      await send('Page.navigate', { url: 'https://www.douyin.com/user/self' });
      await sleep(9000);
      try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
      try { await send('Page.bringToFront'); } catch {}
    }
  } catch {}
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const visible = await ev(`(() => { const d=document.querySelector('[data-e2e="im-dialog"]'); if(!d) return false; const r=d.getBoundingClientRect(); return r.width>200 && r.height>200 && r.x>0; })()`);
    if (visible) return true;
    // IM_ENTRY_FALLBACK_V1：先找 im-entry；找不到就点导航里的「消息」；还不行就回个人页重试
    const box = await ev(`(() => {
      const e = document.querySelector('[data-e2e="im-entry"]');
      if (e) { const r = e.getBoundingClientRect(); if (r.width > 4) return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; }
      const cands = [...document.querySelectorAll('div,span,a,li')].filter(n => (n.textContent || '').trim() === '消息' && n.getBoundingClientRect().top < 120);
      if (cands.length) { const r = cands[0].getBoundingClientRect(); return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; }
      return null;
    })()`);
    if (!box) { await send('Page.navigate', { url: 'https://www.douyin.com/user/self' }); await sleep(9000);
      try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
      try { await send('Page.bringToFront'); } catch {}
      continue; }
    await clickAt(box);
    await sleep(3000);
  }
  return !!(await ev(`(() => { const d=document.querySelector('[data-e2e="im-dialog"]'); if(!d) return false; const r=d.getBoundingClientRect(); return r.width>200 && r.height>200; })()`));
}

const ok = await ensureIm();
if (!ok) { console.log(JSON.stringify({ ok: false, error: '私信弹层没打开' })); process.exit(1); }

const readRows = () => ev(`(() => {
  const rows = [...document.querySelectorAll('[data-e2e="conversation-item"]')];
  return rows.map(r => {
    const t = (r.innerText || '').replace(/\\s+/g, ' ').trim();
    const nameEl = r.querySelector('.conversationConversationItemtitle,[data-e2e="conversation-name"]');
    const name = (nameEl?.textContent || t.split(' ')[0] || '').trim();
    return { name, text: t.slice(0, 120) };
  }).filter(r => r.name && r.name !== '消息');
})()`);

if (cmd === 'open') { console.log(JSON.stringify({ ok: true, opened: true })); ws.close(); process.exit(0); }

if (cmd === 'read') {
  console.log(JSON.stringify({ ok: true, rows: await readRows() }));
  ws.close(); process.exit(0);
}

if (cmd === 'send') {
  const to = argOf('--to');
  const text = argOf('--text');
  if (!to || !text) { console.log(JSON.stringify({ ok: false, error: '缺 --to 或 --text' })); ws.close(); process.exit(1); }
  const row = await ev(`(() => {
    const NAME = ${JSON.stringify(to)};
    const rows=[...document.querySelectorAll('[data-e2e="conversation-item"]')];
    const nameOf=r=>((r.querySelector('.conversationConversationItemtitle,[data-e2e="conversation-name"]')?.textContent)||((r.innerText||'').split('\\n')[0])||'').trim();
    const hit=rows.find(r => nameOf(r) === NAME);
    if(!hit) return null; const b=hit.getBoundingClientRect(); return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)};
  })()`);
  if (!row) { console.log(JSON.stringify({ ok: false, error: '没找到会话：' + to })); ws.close(); process.exit(0); }
  await clickAt(row); await sleep(1800);
  const box = await ev(`(() => {
    const root=document.querySelector('[data-e2e="im-dialog"]'); if(!root) return null;
    const cands=[...root.querySelectorAll('div[contenteditable="true"],textarea,[role="textbox"]')];
    let best=null;
    for (const e of cands) { const r=e.getBoundingClientRect(); if(r.width<80||r.height<16) continue; const score=r.y; if(!best||score>best.score) best={score,x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}; }
    return best ? {x:best.x,y:best.y} : null;
  })()`);
  if (!box) { console.log(JSON.stringify({ ok: false, error: '找不到输入框' })); ws.close(); process.exit(0); }
  await clickAt(box); await sleep(400);
  // 先把输入框清空，避免"预检写一遍 + 真发又写一遍"变成两份
  for (const k of ['a']) await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: 'Key' + k.toUpperCase(), modifiers: 2, windowsVirtualKeyCode: 65 });
  for (const k of ['a']) await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: 'Key' + k.toUpperCase(), modifiers: 2, windowsVirtualKeyCode: 65 });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await sleep(200);
  // DM_TYPE_V1：insertText 只改 DOM，不触发受控输入框的状态，发送按钮一直是灰色。
  // 改成逐字派发 char 事件，让页面认为"键盘真的在打字"。
  for (const ch of Array.from(String(text))) {
    await send('Input.dispatchKeyEvent', { type: 'char', text: ch, key: ch });
    await sleep(18);
  }
  await sleep(600);
  const inBox = String(await ev("(() => { const a=document.activeElement; return a && a.getAttribute && a.getAttribute('contenteditable')==='true' ? a.innerText : ''; })()") || '');
  console.log(JSON.stringify({ ok: true, staged: inBox.slice(0, 80), willSend: go }));
  if (!go) {
    // 预检不留下草稿
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
    await sleep(200);
  }
  if (go) {
    // DM_SEND_V3：Enter 在抖音的 contenteditable 里不一定生效。
    // 先按一次"带 text 的 Enter"，失败再找页面上的发送按钮点一下。
    const pressEnter = async (withText) => {
      const base = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(withText ? { text: '\r', unmodifiedText: '\r' } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    };
    const clickSendButton = async () => {
      const btn = await ev(`(() => {
        const root = document.querySelector('[data-e2e="im-dialog"]');
        if (!root) return null;
        const cands = [...root.querySelectorAll('button,div,span')].filter((e) => {
          const txt = (e.textContent || '').trim();
          const r = e.getBoundingClientRect();
          return r.width > 20 && r.height > 16 && (txt === '发送' || txt === 'Send' || e.getAttribute('aria-label') === '发送');
        });
        const el = cands[cands.length - 1];
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      })()`);
      if (!btn) return false;
      await clickAt(btn);
      return true;
    };
    await pressEnter(true);
    // DM_VERIFY_V2（2026-11-26 她的来信）：旧判定只看 body.innerText 里有没有前 12 个字，
    // 消息被虚拟化/换行时即使发出去了也会判失败，于是只回一个 sent:false 没有原因。
    // 新判定：①优先找自己发的最后几条气泡里是否含正文前 8 字；②退而看输入框是否被清空。
    const head = String(text).slice(0, 8);
    const probe = async () => {
      const bubble = Boolean(await ev(`(() => {
        const root = document.querySelector('[data-e2e="im-dialog"]');
        if (!root) return false;
        const dlg = root.getBoundingClientRect();
        const midX = dlg.x + dlg.width / 2;
        const nodes = [...root.querySelectorAll('[data-e2e="msg-item-content"],[data-e2e="message-content"]')];
        for (let i = nodes.length - 1; i >= 0 && i >= nodes.length - 8; i -= 1) {
          const n = nodes[i];
          // 抖音现在的节点没有 isFromMe 类，用左右位置判方向（自己发的靠右）
          const rr = n.getBoundingClientRect();
          const mine = rr.x > midX;
          const txt = (n.innerText || '').replace(/\s+/g, ' ').trim();
          if (mine && txt.includes(${JSON.stringify('HEAD_PLACEHOLDER')})) return true;
        }
        return false;
      })()`.replace('HEAD_PLACEHOLDER', head)));
      const boxNow = String(await ev(`(() => {
        const a = document.activeElement;
        if (!a) return '';
        if (a.getAttribute && a.getAttribute('contenteditable') === 'true') return a.innerText || '';
        if (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') return a.value || '';
        return '';
      })()`)).trim();
      return { bubble, cleared: !boxNow };
    };
    let verdict = { bubble: false, cleared: false };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      verdict = await probe();
      if (verdict.bubble || verdict.cleared) break;
      await sleep(500);
    }
    if (!verdict.bubble && !verdict.cleared) {
      const clicked = await clickSendButton();
      if (clicked) {
        for (let attempt = 0; attempt < 10; attempt += 1) {
          verdict = await probe();
          if (verdict.bubble || verdict.cleared) break;
          await sleep(500);
        }
      }
    }
    if (!verdict.bubble && !verdict.cleared) {
      await pressEnter(false);
      for (let attempt = 0; attempt < 8; attempt += 1) {
        verdict = await probe();
        if (verdict.bubble || verdict.cleared) break;
        await sleep(500);
      }
    }
    let has = Boolean(verdict.bubble || verdict.cleared);
    // DM_RECHECK_V1（2026-12-02 她的来信）：消息可能已经发出去，但气泡探测因为方向判断
    // 或文本归一化差异看不到 —— 这里再回读一次会话（按 fromMe 取自己发的），有就判成功，
    // 避免「已发出却报失败」让她重复发同一句。
    let recheck = false;
    if (!has) {
      await sleep(1500);
      try {
        const mineList = await ev(`(() => {
          const root = document.querySelector('[data-e2e="im-dialog"]');
          if (!root) return [];
          const midX = root.getBoundingClientRect().x + root.getBoundingClientRect().width / 2;
          const nodes = [...root.querySelectorAll('[data-e2e="msg-item-content"],[data-e2e="message-content"]')];
          return nodes.map((n) => {
            const r = n.getBoundingClientRect();
            return {
              text: (n.innerText || '').replace(/\\s+/g, ' ').trim(),
              fromMe: !!n.querySelector('[class*="isFromMe"]') || r.x > midX
            };
          }).filter((x) => x.fromMe && x.text);
        })()`);
        const head8 = String(text).slice(0, 8).replace(/\s+/g, ' ').trim();
        recheck = Array.isArray(mineList) && head8.length > 0
          && mineList.slice(-8).some((x) => String(x.text).includes(head8));
      } catch {}
      if (recheck) has = true;
    }
    try {
      const sentFile = path.join(process.env.CETVIA_ABILITY_STATE, 'douyin-im-sent.json');
      const prev = fs.existsSync(sentFile) ? JSON.parse(fs.readFileSync(sentFile, 'utf8')) : {};
      prev[String(text).slice(0, 60)] = Date.now();
      const keys = Object.keys(prev);
      if (keys.length > 100) keys.slice(0, keys.length - 60).forEach((k) => delete prev[k]);
      fs.writeFileSync(sentFile, JSON.stringify(prev), 'utf8');
    } catch {}
    if (!has) {
      let shot = '';
      try {
        const cap = await send('Page.captureScreenshot', { format: 'png' });
        if (cap && cap.data) {
          const dir = path.join(process.env.CETVIA_ABILITY_WORKSPACE, 'shots');
          fs.mkdirSync(dir, { recursive: true });
          shot = dir + '/douyin-send-fail-' + Date.now() + '.png';
          fs.writeFileSync(shot, Buffer.from(cap.data, 'base64'));
        }
      } catch {}
      console.log(JSON.stringify({ ok: false, sent: false, uncertain: true, error: '没确认发出（不确定）：气泡里没找到这条，输入框也没清空', diag: { bubble: verdict.bubble, boxCleared: verdict.cleared, recheck }, advice: '先读一次会话核对（node douyin-im.mjs read --to 名字），确认没有再重发；已发出而误报的，不要重复发。', shot }));
    } else {
      console.log(JSON.stringify({ ok: true, sent: true, how: verdict.bubble ? 'bubble' : (verdict.cleared ? 'box-cleared' : 're-read') }));
    }
  }
  ws.close(); process.exit(0);
}

console.log(JSON.stringify({ ok: false, error: '未知命令：' + cmd }));
ws.close(); process.exit(1);
