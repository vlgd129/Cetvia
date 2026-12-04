import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';

// Real production chat UI, a synthetic bridge and synthetic identity. Every send
// is blocked. Optional --bridge-config reads only a real sticker catalogue and
// its authenticated image proxy; it never reads real chat, personality or memory.
const root = fileURLToPath(new URL('../', import.meta.url));
const portableName = existsSync(path.join(root, 'app-core/chat/server.mjs')) ? 'app-core' : 'tools';
const installed = existsSync(path.join(root, portableName, 'chat/server.mjs'));
const portable = installed ? path.join(root, portableName) : path.resolve(root, '../whale-framework/portable');
const { startChatServer } = await import(pathToFileURL(path.join(portable, 'chat/server.mjs')));
const { createExistingBridgeDialogue } = await import(pathToFileURL(path.join(portable, 'integrated/existing-bridge.mjs')));
const { createStickerCollection } = await import(pathToFileURL(path.join(portable, 'chat/stickers.mjs')));
const { createMediaLibrary, inspectImage } = await import(pathToFileURL(path.join(root, 'cetviabridge/media-library.mjs')));
const args = process.argv.slice(2);
let bridgeConfig, bridgeOrigin = 'http://127.0.0.1:3100';
let browserSandbox = true;
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--no-browser-sandbox') browserSandbox = false;
  else if (args[index] === '--bridge-config') bridgeConfig = args[++index];
  else if (args[index] === '--bridge-origin') bridgeOrigin = args[++index];
  else throw Error('Unknown option: ' + args[index]);
}
assert.match(bridgeOrigin, /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/);
assert.ok(Number(new URL(bridgeOrigin).port) <= 65535);
if (bridgeConfig !== undefined) assert.ok(path.isAbsolute(bridgeConfig) && path.basename(bridgeConfig) === 'config.json');
const outputRoot = path.resolve(root, installed ? 'local/verification' : '../../outputs/Cetvia');
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(path.join(outputRoot, 'chat026-'));
const local = path.join(output, 'local');
const profile = path.join(output, 'profile');
await mkdir(local); await mkdir(profile);
const unlockCode = 'synthetic-chat-026-unlock';
const syntheticToken = 'synthetic-chat-026-console-token';
const key = 'private:88002';
let turnState = 'delivered';
let blockedSendCalls = 0;
const upstream = [];
const md5s = Array.from({ length: 48 }, (_, index) => createHash('md5').update('synthetic-' + index).digest('hex'));

function png(index) {
  const side = 96;
  const colors = [[64, 156, 185], [239, 184, 92], [164, 137, 203], [114, 181, 146], [225, 142, 158], [119, 165, 224]];
  const color = colors[index % colors.length];
  const scan = Buffer.alloc((side * 4 + 1) * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const offset = y * (side * 4 + 1) + 1 + x * 4;
    let pixel = [244, 248, 252];
    if ((x - 48) ** 2 + (y - 48) ** 2 < 39 ** 2) pixel = color;
    if (((x - 34) ** 2 + (y - 40) ** 2 < 4 ** 2) || ((x - 62) ** 2 + (y - 40) ** 2 < 4 ** 2)) pixel = [20, 52, 77];
    if (y >= 54 && y < 64 && Math.abs(x - 48) < 12 - Math.floor((y - 54) / 2)) pixel = [255, 255, 255];
    scan.set([...pixel, 255], offset);
  }
  const chunk = (name, data) => {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length); bytes.write(name, 4); data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(side); header.writeUInt32BE(side, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(scan)), chunk('IEND', Buffer.alloc(0))]);
}

const fake = createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture.invalid');
  upstream.push({ path: url.pathname, method: req.method, authenticated: req.headers['x-console-token'] === syntheticToken });
  try {
    if (req.method !== 'GET') { blockedSendCalls++; throw Error('Acceptance blocks all sends'); }
    if (req.headers['x-console-token'] !== syntheticToken) return res.writeHead(401).end();
    const json = data => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (url.pathname === '/api/panel/conn') return json({ ok: true, bridge: true, dshReady: true });
    if (url.pathname === '/api/console/turn-state') {
      assert.equal(url.searchParams.get('key'), key);
      return json({ ok: true, key, state: turnState });
    }
    if (url.pathname === '/api/stickers') return json({ ok: true, total: 48, matched: 48, truncated: false,
      stickers: md5s.map((md5, index) => ({ id: 'fixture-' + index, md5, desc: '合成表情 ' + (index + 1),
        url: 'https://p.qpic.cn/synthetic/' + index + '.png' })), syncedAt: Date.now() });
    if (url.pathname === '/api/stickers/image') {
      const index = md5s.indexOf(url.searchParams.get('md5'));
      if (index < 0) return res.writeHead(404).end();
      return res.writeHead(200, { 'content-type': 'image/png' }).end(png(index));
    }
    res.writeHead(404).end();
  } catch { res.writeHead(405).end(); }
});
await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve));
const fakeOrigin = 'http://127.0.0.1:' + fake.address().port;
const fixtureConfig = path.join(output, 'config.json');
const fixtureLog = path.join(output, 'chat.jsonl');
await writeFile(fixtureConfig, JSON.stringify({ ownerQQ: 88002, consoleToken: syntheticToken }));
await writeFile(fixtureLog, Array.from({ length: 80 }, (_, index) => JSON.stringify({ role: index % 2 ? 'assistant' : 'user',
  text: index % 2 ? '合成回复：验证聊天三态与页面保留，未连接真实对话。' : '合成消息：这条仅用于独立界面验收。',
  at: Date.now() - (80 - index) * 60_000, source: 'console', requestId: 'synthetic-turn-' + index })).join('\n') + '\n');
const dialogue = createExistingBridgeDialogue({ origin: fakeOrigin, bridgeConfig: fixtureConfig, chatLog: fixtureLog });
const mediaLibrary = await createMediaLibrary({ local });
let realAccess;
if (bridgeConfig) {
  for (const [file, max] of [[bridgeConfig, 1024 * 1024], [path.join(path.dirname(bridgeConfig), 'state/console-token'), 512]]) {
    const stat = await lstat(file);
    assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= max && path.relative(file, await realpath(file)) === '', 'Unsafe bridge credential path');
  }
  const config = JSON.parse(await readFile(bridgeConfig, 'utf8'));
  const token = (await readFile(path.join(path.dirname(bridgeConfig), 'state/console-token'), 'utf8')).trim();
  assert.match(token, /^[A-Za-z0-9_-]{16,128}$/);
  assert.ok(config && typeof config === 'object');
  realAccess = { origin: bridgeOrigin, consoleToken: token, scope: 'read-only-sticker-verification' };
}
const stickerRequests = [];
const stickers = await createStickerCollection({ local, mediaLibrary, inspectImage,
  getAccess: async () => realAccess ?? { origin: fakeOrigin, consoleToken: syntheticToken, scope: 'synthetic-sticker-verification' },
  fetchImpl: (input, options) => {
    const url = new URL(input);
    assert.equal(options.method, 'GET', 'Read-only acceptance refuses every POST');
    assert.equal(url.origin, realAccess?.origin ?? fakeOrigin);
    assert.ok(['/api/stickers', '/api/stickers/image'].includes(url.pathname));
    stickerRequests.push({ path: url.pathname, authenticated: Boolean(options.headers['x-console-token']) });
    return fetch(input, options);
  },
  deliver: async () => { blockedSendCalls++; throw Error('Acceptance blocks all sends'); },
});
const server = await startChatServer({ port: 0, code: unlockCode, runtime: 'cetvia', chatMode: 'existing-bridge',
  localDirectory: local, stickers, dialogue: { state: dialogue.state,
    send: async () => { blockedSendCalls++; throw Error('Acceptance blocks all sends'); } } });
const chrome = path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
const child = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  ...(!browserSandbox ? ['--no-sandbox'] : []), '--disable-background-networking', '--disable-extensions',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
{ windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: profile, TMP: profile } });
let socket, call;
const rendererErrors = [];
async function until(check, message, duration = 15000) {
  const end = Date.now() + duration;
  while (Date.now() < end) { const value = await check().catch(() => null); if (value) return value; await delay(20); }
  throw Error(message);
}
try {
  const port = await until(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'Chrome startup');
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0; const pending = new Map();
  socket.addEventListener('message', event => {
    const item = JSON.parse(event.data);
    if (item.method === 'Runtime.exceptionThrown') rendererErrors.push(item.params.exceptionDetails.text);
    const callback = pending.get(item.id);
    if (!callback) return;
    pending.delete(item.id);
    item.error ? callback.reject(Error(item.error.message)) : callback.resolve(item.result);
  });
  call = (method, params = {}) => new Promise((resolve, reject) => {
    const sequence = ++id; pending.set(sequence, { resolve, reject }); socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  const run = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await call('Runtime.enable'); await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.chat026={stateRequests:0,pendingState:0};const originalFetch=window.fetch.bind(window);
    window.fetch=async(input,...options)=>{const state=String(input).startsWith('/chat/api/state');if(state){window.chat026.stateRequests++;window.chat026.pendingState++}
      try{return await originalFetch(input,...options)}finally{if(state)window.chat026.pendingState--}};
  ` });
  await call('Page.navigate', { url: server.url });
  await until(() => run("!document.querySelector('#locked').hidden"), 'Unlock form');
  await run(`(async()=>{
    const response=await fetch('/chat/api/unlock',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:${JSON.stringify(unlockCode)}})});
    if(!response.ok)throw Error('Unlock rejected');location.reload();
  })()`);
  await until(() => run("document.querySelector('#turn-status')?.textContent==='已送达' && document.querySelector('#messages')?.children.length===80"), 'First delivered state');
  await run(`(()=>{document.querySelector('#draft').value='未发送草稿：切换回来继续写';document.querySelector('#draft').dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#scroll-area').scrollTop=137;document.querySelector('#scroll-area').dispatchEvent(new Event('scroll'));
    window.chat026.firstMessage=document.querySelector('#messages').children[10];})()`);
  const screenshots = [];
  const measurements = [];
  for (const [state, label, filename] of [['delivered', '已送达', '01-delivered.png'], ['thinking', '她正在说…', '02-thinking.png'], ['channel_down', '通道断了·正在重连', '03-channel-down.png']]) {
    turnState = state;
    const previousReads = await run('window.chat026.stateRequests');
    await run("window.dispatchEvent(new Event('cetvia:sticker-updated'))");
    await until(() => run('document.querySelector("#turn-status").textContent===' + JSON.stringify(label) + ' && window.chat026.stateRequests>' + previousReads + ' && window.chat026.pendingState===0'), 'State ' + state);
    await delay(50);
    const before = await run('window.chat026.stateRequests');
    const retained = await run(`(()=>{let kept=0;for(let index=0;index<10;index++){
      window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('cetvia:chat-resume'));
      if(document.querySelector('#turn-status').textContent===${JSON.stringify(label)} && document.querySelector('#scroll-area').scrollTop===137 &&
        document.querySelector('#draft').value==='未发送草稿：切换回来继续写' && document.querySelector('#messages').children[10]===window.chat026.firstMessage)kept++;
    }return kept})()`);
    await delay(100);
    const after = await run('window.chat026.stateRequests');
    assert.equal(retained, 10); assert.equal(after, before);
    measurements.push({ state, label, resumeEvents: 10, beforeRequests: before, afterRequests: after, preserved: '10/10' });
    await writeFile(path.join(output, filename), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    screenshots.push(filename);
  }
  turnState = 'delivered';
  await run("window.dispatchEvent(new Event('cetvia:sticker-updated'))");
  await until(() => run("document.querySelector('#turn-status').textContent==='已送达'"), 'Channel recovery');
  await run("document.querySelector('#sticker-toggle').click()");
  await until(() => run("document.querySelectorAll('.sticker-tile').length>=1"), 'Sticker grid');
  await run("for(const image of document.querySelectorAll('.sticker-image'))image.loading='eager'");
  const images = await until(() => run(`(()=>{
    const images=[...document.querySelectorAll('.sticker-image')];const loaded=images.filter(image=>image.complete&&image.naturalWidth>0).length;
    if(loaded<${realAccess ? 12 : 48})return null;
    return {rendered:document.querySelectorAll('.sticker-tile').length,loaded,allSameOrigin:images.every(image=>new URL(image.src).origin===location.origin),
      allProxy:images.every(image=>new URL(image.src).pathname==='/chat/api/stickers/image'),externalImages:images.filter(image=>new URL(image.src).origin!==location.origin).length};
  })()`), 'Authenticated local proxy images', 30000);
  assert.equal(images.allSameOrigin, true); assert.equal(images.allProxy, true); assert.equal(images.externalImages, 0);
  await writeFile(path.join(output, '04-sticker-proxy.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  screenshots.push('04-sticker-proxy.png');
  assert.equal(blockedSendCalls, 0); assert.deepEqual(rendererErrors, []);
  assert.ok(stickerRequests.some(request => request.path === '/api/stickers/image' && request.authenticated));
  assert.ok(upstream.filter(request => request.path === '/api/console/turn-state').every(request => request.authenticated));
  const report = { status: 'passed', environment: 'Real Chromium, production chat assets, synthetic conversation and turn-state bridge',
    browserSandbox, stickerSource: realAccess ? 'Read-only existing bridge catalogue/image proxy' : 'Synthetic authenticated bridge PNG fixtures',
    screenshots, measurements, images, stickerRequests, upstream, blockedSendCalls, productionSendCalls: 0, rendererErrors };
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: 'passed', output, screenshots, measurements, images, stickerSource: report.stickerSource, productionSendCalls: 0 }));
} finally {
  if (socket?.readyState === 1 && call) await Promise.race([call('Browser.close').catch(() => {}), delay(1000)]);
  socket?.close(); child.kill();
  await server.close(); await dialogue.close(); await stickers.close();
  fake.closeAllConnections(); await new Promise(resolve => fake.close(resolve));
}
