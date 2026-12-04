import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Outbox } from '../src/storage/outbox.mjs';

const command = {
  key: 'reply:123',
  action: 'send_private_msg',
  params: { user_id: '123', message: [{ type: 'text', data: { text: 'mock message' } }] }
};
const confirmed = messageId => ({ status: 'confirmed', messageId });
const errorCode = code => error => error?.code === code;

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-outbox-'));
  const file = path.join(directory, 'messages.db');
  const stores = new Set();
  t.after(() => {
    for (const store of stores) store.close();
    assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-outbox-[^/\\]+$/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return {
    file,
    open(options = {}) {
      const store = new Outbox({ file, provider: 'fixture-a', accountId: '9000', ...options });
      stores.add(store);
      return store;
    },
    close(store) {
      store.close();
      stores.delete(store);
    }
  };
}

test('persistent idempotency deduplicates ordered JSON keys across providers and rejects changed payloads', t => {
  const env = fixture(t);
  const first = env.open();
  const initial = first.enqueue(command);
  assert.equal(initial.status, 'pending');
  env.close(first);
  const reopened = env.open({ provider: 'fixture-b' });
  assert.deepEqual(reopened.enqueue({
    key: command.key,
    action: command.action,
    params: { message: [{ data: { text: 'mock message' }, type: 'text' }], user_id: '123' }
  }), initial);
  assert.throws(() => reopened.enqueue({ ...command, params: { user_id: '123', message: 'different' } }),
    errorCode('REQUEST_KEY_CONFLICT'));
  const otherAccount = env.open({ accountId: '9001' });
  assert.equal(otherAccount.enqueue(command).provider, 'fixture-a');
  assert.equal(reopened.stats().pending, 1);
});

test('one account has one sender across providers and graceful release invalidates the old handle', async t => {
  const env = fixture(t);
  const first = env.open();
  const second = env.open({ provider: 'fixture-b' });
  const third = env.open({ accountId: '9001' });
  const old = first.claimSender({ owner: 'worker-a' });
  assert.throws(() => second.claimSender({ owner: 'worker-b' }), errorCode('SENDER_ALREADY_CLAIMED'));
  const other = third.claimSender({ owner: 'worker-c' });
  assert.equal(other.generation, 1);
  assert.throws(() => second.releaseSender(old), errorCode('STALE_SENDER'));
  first.releaseSender(old);
  const next = second.claimSender({ owner: 'worker-b' });
  assert.equal(next.generation, old.generation + 1);
  assert.equal(second.senderState().owner, 'worker-b');
  assert.throws(() => first.releaseSender(old), errorCode('STALE_SENDER'));
  await assert.rejects(first.dispatch(old, command.key, () => assert.fail('stale sender called transport')), errorCode('STALE_SENDER'));
  second.releaseSender(next);
  third.releaseSender(other);
});

test('a separate process cannot claim or recover a live account sender', t => {
  const env = fixture(t);
  const first = env.open();
  const active = first.claimSender({ owner: 'original' });
  const fixtureProgram = `
    import { Outbox } from ${JSON.stringify(new URL('../src/storage/outbox.mjs', import.meta.url).href)};
    const outbox = new Outbox({ file: process.argv[1], provider: 'fixture-b', accountId: '9000' });
    const codes = [];
    for (const tryClaim of [
      () => outbox.claimSender({ owner: 'competing' }),
      () => outbox.recoverSender({ owner: 'competing', expectedGeneration: ${active.generation} })
    ]) {
      try { tryClaim(); codes.push('unexpected-success'); }
      catch (error) { codes.push(error.code); }
    }
    outbox.close();
    console.log(JSON.stringify(codes));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', fixtureProgram, env.file], { timeout: 10000, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr || String(child.error));
  assert.deepEqual(JSON.parse(child.stdout), ['SENDER_ALREADY_CLAIMED', 'SENDER_EXIT_UNVERIFIED']);
  assert.equal(first.senderState().owner, 'original');
  first.releaseSender(active);
});

test('cross-provider handoff does not silently reinterpret a pending send', async t => {
  const env = fixture(t);
  const original = env.open();
  const target = env.open({ provider: 'fixture-b' });
  original.enqueue(command);
  const sender = target.claimSender({ owner: 'worker-b' });
  await assert.rejects(target.dispatch(sender, command.key, () => assert.fail('cross-provider send')),
    errorCode('REQUEST_PROVIDER_MISMATCH'));
  assert.equal(target.get(command.key).status, 'pending');
});

test('in-flight send holds the account fence and the dispatch record is visible before transport', async t => {
  const env = fixture(t);
  const first = env.open();
  const second = env.open();
  const owner = first.claimSender({ owner: 'worker-a' });
  first.enqueue(command);
  first.enqueue({ ...command, key: 'reply:next' });
  let finish;
  let transportCalls = 0;
  const active = first.dispatch(owner, command.key, request => {
    transportCalls++;
    assert.equal(second.get(request.key).status, 'dispatching');
    assert.equal(request.generation, owner.generation);
    assert.deepEqual(request.params, command.params);
    return new Promise(resolve => { finish = resolve; });
  });
  assert.equal(first.stats().dispatching, 1);
  assert.equal((await second.dispatch(owner, command.key, () => assert.fail('duplicate send'))).status, 'dispatching');
  await assert.rejects(second.dispatch(owner, 'reply:next', () => assert.fail('overlapping send')), errorCode('SEND_IN_PROGRESS'));
  assert.throws(() => second.releaseSender(owner), errorCode('SEND_IN_PROGRESS'));
  assert.throws(() => first.close(), errorCode('SEND_IN_PROGRESS'));
  finish(confirmed('-9223372036854775808'));
  const result = await active;
  assert.equal(result.status, 'confirmed');
  assert.equal(result.messageId, '-9223372036854775808');
  assert.deepEqual(await second.dispatch(owner, command.key, () => assert.fail('confirmed send repeated')), result);
  assert.equal(transportCalls, 1);
  second.releaseSender(owner);
});

test('explicit rejection and ambiguous failures are terminal and can never be replayed by dispatch', async t => {
  const env = fixture(t);
  const outbox = env.open();
  const owner = outbox.claimSender({ owner: 'worker-a' });
  const cases = [
    [{ status: 'rejected', code: 'CHAT_BLOCKED' }, 'rejected', 'CHAT_BLOCKED'],
    [{ status: 'unknown', code: 'REQUEST_TIMEOUT' }, 'unknown', 'REQUEST_TIMEOUT'],
    [{ status: 'confirmed', messageId: 9007199254740992 }, 'unknown', 'INVALID_CONFIRMATION'],
    [{ status: 'async' }, 'unknown', 'INVALID_TRANSPORT_RESULT'],
    [new Error('private details must not be stored'), 'unknown', 'TRANSPORT_FAILED']
  ];
  for (const [index, [outcome, state, code]] of cases.entries()) {
    const key = `case:${index}`;
    outbox.enqueue({ ...command, key });
    const row = await outbox.dispatch(owner, key, () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    });
    assert.equal(row.status, state);
    assert.equal(row.code, code);
    assert.equal(row.messageId, null);
    assert.deepEqual(await outbox.dispatch(owner, key, () => assert.fail('terminal send repeated')), row);
  }
  assert.deepEqual(outbox.stats(), { pending: 0, dispatching: 0, confirmed: 0, rejected: 1, unknown: 4 });
  assert.deepEqual(outbox.list({ status: 'unknown', limit: 2 }).map(row => row.key), ['case:1', 'case:2']);
  assert.throws(() => outbox.reconcileUnknown(owner, 'case:1', confirmed('not-a-receipt')),
    errorCode('INVALID_RECONCILIATION'));
  assert.equal(outbox.get('case:1').status, 'unknown');
  const known = outbox.reconcileUnknown(owner, 'case:1', confirmed('-21'));
  assert.equal(known.status, 'confirmed');
  assert.equal(known.messageId, '-21');
  assert.equal(known.priorUnknownCode, 'REQUEST_TIMEOUT');
  assert.ok(known.reconciledAt);
  assert.throws(() => outbox.reconcileUnknown(owner, 'case:1', confirmed('-21')), errorCode('REQUEST_NOT_UNKNOWN'));
});

test('recovery requires the previous local process to have exited and fences a crashed dispatch', async t => {
  const env = fixture(t);
  const outbox = env.open();
  const live = outbox.claimSender({ owner: 'live' });
  assert.throws(() => outbox.recoverSender({ owner: 'other', expectedGeneration: live.generation }),
    errorCode('SENDER_EXIT_UNVERIFIED'));
  outbox.releaseSender(live);

  const fixtureProgram = `
    import { Outbox } from ${JSON.stringify(new URL('../src/storage/outbox.mjs', import.meta.url).href)};
    const outbox = new Outbox({ file: process.argv[1], provider: 'fixture-a', accountId: '9000' });
    const owner = outbox.claimSender({ owner: 'departed' });
    const command = ${JSON.stringify(command)};
    outbox.enqueue(command);
    outbox.enqueue({ ...command, key: 'pending-after-crash' });
    await outbox.dispatch(owner, command.key, () => process.exit(0));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', fixtureProgram, env.file], { timeout: 10000, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr || String(child.error));
  env.close(outbox);

  const restarted = env.open();
  const stale = restarted.senderState();
  assert.equal(stale.owner, 'departed');
  assert.equal(restarted.get(command.key).status, 'dispatching');
  assert.throws(() => restarted.claimSender({ owner: 'replacement' }), errorCode('SENDER_ALREADY_CLAIMED'));
  assert.throws(() => restarted.recoverSender({ owner: 'replacement', expectedGeneration: stale.generation + 1 }),
    errorCode('STALE_SENDER'));
  const recovered = restarted.recoverSender({ owner: 'replacement', expectedGeneration: stale.generation });
  assert.equal(recovered.generation, stale.generation + 1);
  const uncertain = await restarted.dispatch(recovered, command.key, () => assert.fail('interrupted send replayed'));
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.code, 'INTERRUPTED_DISPATCH');
  assert.equal(restarted.get('pending-after-crash').status, 'pending');
  const sent = await restarted.dispatch(recovered, 'pending-after-crash', () => confirmed(23));
  assert.equal(sent.status, 'confirmed');
});

test('supplied actions and identifiers cannot turn this ledger into an arbitrary gateway caller', t => {
  const outbox = fixture(t).open();
  assert.throws(() => outbox.enqueue({ ...command, action: 'set_group_leave' }), errorCode('INVALID_SEND_ACTION'));
  assert.throws(() => outbox.enqueue({ ...command, action: 'set_group_ban' }), errorCode('INVALID_SEND_PARAMS'));
  assert.throws(() => outbox.enqueue({ ...command, action: 'delete_msg', params: { message_id: -7 } }),
    errorCode('INVALID_SEND_PARAMS'));
  assert.throws(() => outbox.enqueue({ ...command, params: { user_id: 9007199254740992, message: 'lossy' } }),
    errorCode('INVALID_SEND_PARAMS'));
  assert.throws(() => outbox.enqueue({ ...command, params: { user_id: '123' } }), errorCode('INVALID_SEND_PARAMS'));
  assert.throws(() => outbox.enqueue({ ...command, key: 'invalid key' }), errorCode('INVALID_REQUEST_KEY'));
  assert.equal(outbox.stats().pending, 0);
});
