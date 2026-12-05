import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { z } from '../cetviabridge/abilities/node_modules/zod/index.js';
import { Client } from '../cetviabridge/abilities/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { McpServer } from '../cetviabridge/abilities/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js';
import { InMemoryTransport } from '../cetviabridge/abilities/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';
import integration from '../cetviabridge/qq-integration.cjs';
import { registerProviderTools } from '../cetviabridge/abilities/provider-tools.mjs';
import { captureProviderTools, createNativeProviderTools } from '../cetviabridge/abilities/native-tools.mjs';
import { createLocalAbilities, nativeTools } from '../cetviabridge/abilities/local-abilities.mjs';
import map from '../cetviabridge/abilities/modules-map.json' with { type: 'json' };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cetvia-abilities-'));
  const local = path.join(root, 'local');
  await fs.mkdir(local);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return local;
}

test('Cetvia ships a provider implementation for every catalog entry', async t => {
  const local = await fixture(t);
  const registered = captureProviderTools(local, z);
  assert.deepEqual([...registered.keys()].sort(), Object.keys(map).sort());
  assert.equal(registered.size, 95);
  const panel = await createLocalAbilities(local).panel('abilityRegistry');
  assert.equal(panel.modules.length, 14);
  assert.equal(panel.modules.reduce((sum, group) => sum + group.nativeCount, 0), Object.keys(nativeTools).length);
});

test('ability settings persist and stop execution before the provider runs', async t => {
  const local = await fixture(t);
  let calls = 0;
  const panel = createLocalAbilities(local);
  const invoke = createLocalAbilities(local).guard('dy_view', () => ++calls);
  await panel.panel('abilityUpdate', { id: 'douyin', enabled: false });
  assert.match((await invoke()).content[0].text, /关闭/);
  assert.equal(calls, 0);
  const { entries } = await panel.panel('abilityAudit');
  assert.equal(entries[0].tool, 'dy_view');
  await panel.panel('abilityUpdate', { id: 'douyin', enabled: true });
  assert.equal(await invoke(), 1);
});

test('local QQ adapter requires app settings and sends only to the configured local tool service', async t => {
  const local = await fixture(t);
  const auth = 'example_console_token_1234';
  let calls = 0;
  const tools = createNativeProviderTools(local, z, async (url, request) => {
    calls++;
    assert.equal(url, 'http://127.0.0.1:3344/api/cetvia/tools');
    assert.equal(request.headers['x-console-token'], auth);
    assert.deepEqual(JSON.parse(request.body), { name: 'getFriends', args: {} });
    return Response.json({ ok: true, result: [{ id: '10001' }] });
  });
  const friends = tools.get('qq_list_friends');
  assert.equal(friends.available(), false);
  await assert.rejects(friends.execute({}, new AbortController().signal), /连接 QQ/);
  await fs.mkdir(path.join(local, 'cetviabridge'));
  await fs.writeFile(path.join(local, 'cetviabridge', 'config.json'), JSON.stringify({
    port: 3344, consoleToken: auth, messaging: { toolsEnabled: true },
  }));
  assert.equal(friends.available(), true);
  assert.deepEqual(await friends.execute({}, new AbortController().signal), [{ id: '10001' }]);
  assert.equal(calls, 1);
  const setting = path.join(local, 'qq-integration.json');
  await fs.writeFile(setting, '{"enabled":false}');
  assert.equal(friends.available(), false);
  await assert.rejects(friends.execute({}, new AbortController().signal), /开启 QQ/);
  assert.equal(calls, 1);
  await fs.writeFile(setting, '{"enabled":true}');
  assert.equal(friends.available(), true);
});

test('a running DSH MCP withdraws QQ tools while panel chat and other abilities remain available', async t => {
  const local = await fixture(t);
  const server = new McpServer({ name: 'test-cetvia', version: '1' });
  const client = new Client({ name: 'test-dsh', version: '1' });
  const refresh = registerProviderTools(server, z, {
    ROOT: local, readConfig: () => ({}), auditFile: path.join(local, 'audit.jsonl'),
    qqIntegrationEnabled: () => integration.readQqIntegration(local),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(() => Promise.all([client.close(), server.close()]));
  const names = async () => (await client.listTools()).tools.map(tool => tool.name);
  const initial = await names();
  for (const name of ['qq_list_friends', 'qq_status', 'qq_send_private_message', 'qq_send_voice']) {
    assert.ok(!initial.includes(name), name);
  }
  for (const name of ['qq_say_panel', 'qq_memory_read', 'qq_feel', 'qq_costs', 'dy_view', 'bili_search']) {
    assert.ok(initial.includes(name), name);
  }
  const setting = path.join(local, 'qq-integration.json');
  await fs.writeFile(setting, '{"enabled":true}');
  refresh();
  assert.ok((await names()).includes('qq_status'));
  await fs.writeFile(setting, '{"enabled":false}');
  const stale = await client.callTool({ name: 'qq_status', arguments: {} });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /QQ 接入已关闭/);
  refresh();
  assert.deepEqual(await names(), initial);
});
