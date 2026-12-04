import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { z } from '../cetviabridge/abilities/node_modules/zod/index.js';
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
});
