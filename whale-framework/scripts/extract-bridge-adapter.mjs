// Apply a bounded mechanical extraction to the isolated migration checkout.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../../whale-bridge-migration/', import.meta.url));
const original = path.join(directory, 'migration-original');
function edit(relative, transform) {
  const file = path.join(directory, relative);
  const input = fs.readFileSync(file, 'utf8');
  const before = path.join(original, relative);
  if (fs.existsSync(before)) throw new Error('已提取过，拒绝重复修改：' + relative);
  const output = transform(input);
  fs.mkdirSync(path.dirname(before), { recursive: true });
  fs.writeFileSync(before, input);
  fs.writeFileSync(file, output);
}
function once(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('预期唯一的修改点不存在：' + before.slice(0, 80));
  return source.replace(before, after);
}
function extractCalls(source, expected, mcp = false) {
  let replaced = 0;
  const expression = /fetch\(`\$\{httpUrl\}\/(\$\{action\}|[a-z_]+)`, \{\r?\n[\s\S]*?signal: AbortSignal\.timeout\((\w+)\),?\r?\n[ \t]*\}\)/g;
  const output = source.replace(expression, (whole, action, timeout) => {
    const body = /^\s*body: ([^\r\n]+),\r?$/m.exec(whole)?.[1];
    const payload = /^JSON\.stringify\((.*)\)$/.exec(body || '')?.[1] ?? (body === "'{}'" ? '{}' : null);
    if (payload === null || !whole.includes("method: 'POST'")) throw new Error('请求形状发生变化，停止自动提取');
    replaced++;
    return `onebotHttp.postRaw(${action === '${action}' ? 'action' : JSON.stringify(action)}, ${payload}, { httpUrl, ${mcp ? 'token, ' : ''}timeoutMs: ${timeout} })`;
  });
  if (replaced !== expected) throw new Error(`HTTP 修改点数量不符：${replaced}/${expected}`);
  return output;
}
edit('src/bridge.js', source => {
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  source = once(source, "import { SnowLumaWebSocketClient, text } from '@snowluma/sdk';",
    "import { SnowLumaAdapter as SnowLumaWebSocketClient, text } from './adapter/snowluma.js';" + nl +
    "import { createOneBotHttpTransport } from './adapter/onebot-http.js';");
  source = once(source, 'async function main() {' + nl + '  const cfg = loadConfig();',
    'async function main() {' + nl + '  const cfg = loadConfig();' + nl +
    '  const onebotHttp = createOneBotHttpTransport({ getConfig: () => cfg.snowluma });');
  return extractCalls(source, 9);
});
edit('src/mcp-snowluma-safe.js', source => {
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  source = once(source, "import { serializeModelData } from './qq-model-view.js';",
    "import { serializeModelData } from './qq-model-view.js';" + nl + "import { createOneBotHttpTransport } from './adapter/onebot-http.js';");
  source = once(source, 'async function onebot(action, params = {}) {',
    'const onebotHttp = createOneBotHttpTransport({ getConfig: getOneBotConfig });' + nl + nl + 'async function onebot(action, params = {}) {');
  return extractCalls(source, 1, true);
});
console.log('已在隔离副本中提取 SDK 连接入口、桥接 9 处和 MCP 1 处 OneBot HTTP 请求。');
