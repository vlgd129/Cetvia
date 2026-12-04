import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const codeRoot = existsSync(path.join(root, 'tools', 'chat', 'sticker-delivery.mjs'))
  ? path.join(root, 'tools') : path.resolve(root, '../whale-framework/portable');
const { values } = parseArgs({ options: { help: { type: 'boolean' }, simulate: { type: 'boolean' }, send: { type: 'boolean' },
  local: { type: 'string' }, origin: { type: 'string' }, 'bridge-config': { type: 'string' },
  key: { type: 'string' }, id: { type: 'string' }, index: { type: 'string' }, 'receipt-file': { type: 'string' } } });
if (values.help) {
  console.log('Cetvia 0.2.3 表情入站验收\n--simulate运行隔离模拟，默认只列出48张收藏。\n' +
    '--local <本副本local> [--bridge-config <config.json> --origin http://127.0.0.1:3100 --key private:QQ]\n' +
    '--send --index 0 或 --id <列表ID> --receipt-file <全新.jsonl>：仅提交一张给DSH，不发QQ；同收据禁止重复发送。');
  process.exit(0);
}
if (values.simulate) {
  assert.equal(Object.keys(values).length, 1);
  const result = spawnSync(process.execPath, ['--test', path.join(codeRoot, 'chat', 'stickers.test.mjs'),
    path.join(codeRoot, 'chat', 'sticker-delivery.test.mjs')], { stdio: 'inherit', windowsHide: true });
  process.exit(result.status ?? 1);
}
let collection;
try {
  const local = path.resolve(values.local || path.join(root, 'local'));
  assert.match(local, /^d:[\\/]/i, 'Use a local D: installation.');
  assert.equal(path.basename(local).toLowerCase(), 'local');
  await mkdir(local, { recursive: true });
  assert.equal(path.relative(local, await realpath(local)), '');
  let config;
  if (values['bridge-config']) config = { origin: values.origin || 'http://127.0.0.1:3100',
    bridgeConfig: path.resolve(values['bridge-config']), key: values.key };
  else {
    const settings = JSON.parse(await readFile(path.join(local, 'cetvia-config.json'), 'utf8'));
    assert.equal(settings.mode, 'existing-bridge'); config = settings.existingBridge;
  }
  const { createDshDialogue } = await import(pathToFileURL(path.join(codeRoot, 'chat', 'dialogue.mjs')).href);
  const { createChatStickers } = await import(pathToFileURL(path.join(codeRoot, 'chat', 'sticker-delivery.mjs')).href);
  const dialogue = createDshDialogue({ baseUrl: config.origin, bridgeConfig: config.bridgeConfig, key: config.key, existingBridge: true });
  collection = await createChatStickers({ root, local, dialogue, mode: 'existing-bridge' });
  const list = await collection.list({ limit: 48, refresh: true });
  console.log(JSON.stringify({ status: 'listed', returned: list.stickers.length, total: list.total,
    truncated: list.truncated, stale: list.stale, ...(list.code ? { code: list.code } : {}),
    stickers: list.stickers.map(({ id, desc, source }) => ({ id, desc, source })) }));
  if (values.send) {
    assert.ok(values['receipt-file'] && (values.id || values.index !== undefined), 'Explicit selection and new receipt file required.');
    const selected = values.id ? list.stickers.find(row => row.id === values.id) : list.stickers[Number(values.index)];
    assert.ok(selected, 'Select one of the listed stickers.');
    const receiptPath = path.resolve(values['receipt-file']);
    assert.ok(receiptPath.startsWith(local + path.sep) && path.extname(receiptPath) === '.jsonl', 'Receipt must stay under this local directory.');
    let handle;
    try { handle = await open(receiptPath, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      console.log(JSON.stringify({ status: 'no-action', code: 'STICKER_ALREADY_CLAIMED', sent: false }));
      process.exitCode = 2;
    }
    if (handle) {
      const requestId = randomUUID();
      try {
        await handle.writeFile(JSON.stringify({ state: 'claimed', requestId, stickerId: selected.id }) + '\n');
        await handle.sync();
        const receipt = await collection.send({ id: selected.id, requestId });
        await handle.writeFile(JSON.stringify(receipt) + '\n'); await handle.sync();
        console.log(JSON.stringify(receipt));
        process.exitCode = receipt.status === 'confirmed' && receipt.serverConfirmed ? 0 : 2;
      } finally { await handle.close(); }
    }
  }
} catch (error) {
  console.log(JSON.stringify({ status: 'failed', code: /^STICKER_[A-Z0-9_]+$/.test(error?.code ?? '') ? error.code : 'STICKER_ACCEPTANCE_FAILED' }));
  process.exitCode = 2;
} finally { await collection?.close(); }
