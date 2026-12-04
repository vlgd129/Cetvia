import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import statusModule from '../electron/cetvia-qq-status.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = await mkdtemp(path.resolve(root, '../../temp/cetvia-022-ui-'));
const chrome = path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
assert.ok(existsSync(chrome));
const diagnostics = [];
let status = { mode: 'external', state: 'connected', qqProcessCount: 6, snowlumaProcessCount: 2,
  webUiPortOpen: true, webUiPort: 5099, oneBotHttpOpen: true, oneBotWsOpen: true,
  qqLoggedIn: true, qqUserId: '88001', nickname: null, friendListLatencyMs: null,
  bridgePort: 3100, bridgeHealthy: true, bridgeOwned: false, qqOwned: false,
  dshReady: true, busy: false, message: '外部桥接和 QQ 连接正常。', cooldownUntil: null,
  memoryCount: 91, starmapMemoryCount: 520, bridgeRttMs: 18, diagnostics: [],
  modeLocked: true, modeNotice: '聊天使用现有桥接。' };
if (process.argv[2]) {
  const configFile = path.resolve(process.argv[2]);
  const cfg = JSON.parse(await readFile(configFile, 'utf8'));
  const token = cfg.consoleToken || (await readFile(path.join(path.dirname(configFile), 'state/console-token'), 'utf8')).trim();
  status = await statusModule.createCetviaQqStatusProbe()({ mode: 'external', origin: 'http://127.0.0.1:3100', token });
  assert.equal(status.bridgeHealthy, true, 'live status must be authenticated');
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, bridge: true }));
  const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (!/^(index.html|icon.png|assets\/[A-Za-z0-9_.-]+)$/.test(relative)) return res.writeHead(404).end();
  try {
    const data = await readFile(path.join(root, 'dist', relative));
    const mime = relative.endsWith('.html') ? 'text/html; charset=utf-8' : relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : 'image/png';
    res.writeHead(200, { 'content-type': mime }).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = path.join(output, 'profile');
await mkdir(profile);
const child = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-extensions', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true,
  env: { ...process.env, TEMP: profile, TMP: profile } });
let socket;
async function until(check, message) {
  const limit = Date.now() + 20000;
  while (Date.now() < limit) { const result = await check().catch(() => null); if (result) return result; await wait(80); }
  throw Error(message);
}
try {
  const port = await until(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'Chrome port');
  const tabs = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
  socket = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (data.method === 'Runtime.exceptionThrown') diagnostics.push(data.params.exceptionDetails.text);
    if (pending.has(data.id)) { const { resolve, reject } = pending.get(data.id); pending.delete(data.id); data.error ? reject(data.error) : resolve(data.result); }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined); return result.result.value;
  };
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.fixtureStatus = ${JSON.stringify(status)};
    window.nativeCalls = [];
    window.cetvia = { qqStatus:async()=>({...window.fixtureStatus}),
      qqExternalSettings:async()=>({expectedSelf:'88001',privateTargets:['88002'],groupTargets:[],tokenFileSelected:true}),
      qqExternalSend:async input=>{ window.nativeCalls.push(input); return {status:'unknown',messageId:'-88003',serverConfirmed:false}; },
      qqExternalPickImage:async()=>({ok:true,result:{id:'fixture-image',name:'fixture.png',bytes:1234}})
    };` });
  await call('Page.navigate', { url: origin + '/#/qq' });
  try { await until(() => run("document.querySelector('.metrics')?.textContent?.includes('3001')"), 'QQ metrics'); }
  catch (error) {
    console.log(JSON.stringify({ diagnostics, page: await run('document.body.innerText'), fixture: await run('typeof window.cetvia?.qqStatus') }));
    throw error;
  }
  const metrics = await run("document.querySelector('.metrics').innerText");
  assert.ok(metrics.includes('记忆条数'));
  if (!process.argv[2]) { assert.ok(metrics.includes('91 条')); assert.ok(metrics.includes('6 个')); }
  await writeFile(path.join(output, '01-external-qq-status.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await run("window.fixtureStatus={...window.fixtureStatus,state:'degraded',bridgeHealthy:false,message:'3100 未监听，请先启动外部桥接。',diagnostics:['3100 未监听，请先启动外部桥接。']}; [...document.querySelectorAll('button')].find(b=>b.textContent.includes('刷新状态')).click()");
  await until(() => run("document.querySelector('.message')?.textContent.includes('3100 未监听')"), 'actionable refusal');
  assert.equal(await run("document.querySelector('.qq-page').textContent.includes('暂未就绪')"), false);
  await writeFile(path.join(output, '02-external-bridge-offline.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  assert.deepEqual(await run('window.nativeCalls'), []);
  assert.deepEqual(diagnostics, []);
  await writeFile(path.join(output, 'verification.json'), JSON.stringify({ status: 'passed', liveStatus: Boolean(process.argv[2]),
    metrics: status, sendCalls: 0, rendererErrors: diagnostics }, null, 2));
  console.log(JSON.stringify({ status: 'passed', output, sendCalls: 0, liveStatus: Boolean(process.argv[2]) }));
} finally {
  socket?.close();
  child.kill();
  await new Promise(resolve => server.close(resolve));
}
