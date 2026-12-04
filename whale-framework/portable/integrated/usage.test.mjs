import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readDshUsage, recordDshUsage } from './usage.mjs';

test('uses measured local usage once, keeps zero, and filters the requested dates', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'cetvia-usage-'));
  const local = path.join(root, 'local');
  const now = 1800000000000;
  try {
    await mkdir(local);
    const read = days => ({ ...readDshUsage(local, { days, now }) });
    assert.deepEqual(read(1), { inputTokens: null, outputTokens: null });
    const entry = { id: 'first-request', at: now - 10, inputTokens: 177, outputTokens: 0 };
    assert.equal(recordDshUsage(local, entry), true);
    assert.equal(recordDshUsage(local, { ...entry, inputTokens: 999 }), false);
    assert.equal(recordDshUsage(local, { ...entry, id: 'previous-date', at: now - 172800000, outputTokens: 12 }), true);
    assert.equal(recordDshUsage(local, { ...entry, id: 'invalid', inputTokens: -1 }), false);
    assert.deepEqual(read(1), { inputTokens: 177, outputTokens: 0 });
    assert.deepEqual(read(3), { inputTokens: 354, outputTokens: 12 });
  } finally { await rm(root, { recursive: true, force: true }); }
});
