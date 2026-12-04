import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createOneBotHttpTransport } from '../../whale-bridge-migration/src/adapter/onebot-http.js';

const root = fileURLToPath(new URL('../../whale-bridge-migration/', import.meta.url));
let requests = 0;
for (const [relative, expected] of [['src/bridge.js', 9], ['src/mcp-snowluma-safe.js', 1]]) {
  const original = fs.readFileSync(path.join(root, 'migration-original', relative), 'utf8');
  const current = fs.readFileSync(path.join(root, relative), 'utf8');
  const before = [...original.matchAll(/fetch\(`\$\{httpUrl\}\/(?:\$\{action\}|[a-z_]+)`, \{\r?\n[\s\S]*?signal: AbortSignal\.timeout\(\w+\),?\r?\n[ \t]*\}\)/g)].map(m => m[0]);
  const after = [...current.matchAll(/onebotHttp\.postRaw\([^\r\n]+\)/g)].map(m => m[0]);
  assert.equal(before.length, expected); assert.equal(after.length, expected);
  for (let i = 0; i < expected; i++) {
    for (const token of ['fixture-token', '', undefined]) {
      function execute(expression) {
        const calls = [];
        const context = vm.createContext({
          httpUrl: 'http://127.0.0.1:3210', token, action: 'send_private_msg', timeoutMs: 12345,
          cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3210', accessToken: token } },
          params: { user_id: 123, message: [{ type: 'reply', data: { id: '-7' } }, { type: 'text', data: { text: '原文 & [CQ:at,qq=all]' } }] },
          messageId: -44, sent: { messageId: -55 },
          fetch: (url, options) => { calls.push({ url, options }); return { rawResponse: true }; },
          AbortSignal: { timeout: ms => ({ fixtureTimeoutMs: ms }) }
        });
        vm.runInContext(`const onebotHttp = (${createOneBotHttpTransport.toString()})({getConfig:()=>cfg.snowluma});`, context);
        vm.runInContext(expression, context);
        return JSON.parse(JSON.stringify(calls));
      }
      assert.deepEqual(execute(after[i]), execute(before[i]), `${relative} request ${i} differs`);
      requests++;
    }
  }
  let restored = current;
  for (let i = 0; i < expected; i++) restored = restored.replace(after[i], before[i]);
  const nl = original.includes('\r\n') ? '\r\n' : '\n';
  if (relative.endsWith('/bridge.js')) {
    restored = restored.replace("import { SnowLumaAdapter as SnowLumaWebSocketClient, text } from './adapter/snowluma.js';" + nl + "import { createOneBotHttpTransport } from './adapter/onebot-http.js';", "import { SnowLumaWebSocketClient, text } from '@snowluma/sdk';");
    restored = restored.replace(nl + '  const onebotHttp = createOneBotHttpTransport({ getConfig: () => cfg.snowluma });', '');
  } else {
    restored = restored.replace(nl + "import { createOneBotHttpTransport } from './adapter/onebot-http.js';", '');
    restored = restored.replace('const onebotHttp = createOneBotHttpTransport({ getConfig: () => getConfig().snowluma });' + nl + nl, '');
  }
  assert.equal(restored, original, `${relative}: unexpected changes outside transport extraction`);
}
const summary = { status: 'passed', httpCases: requests, extractedCalls: 10, businessLogicOutsideExtractionUnchanged: true,
  note: '使用原请求源码与新请求源码在相同模拟环境逐项比对，不发送真实消息。' };
fs.writeFileSync(path.join(root, 'migration-extraction-verification.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
