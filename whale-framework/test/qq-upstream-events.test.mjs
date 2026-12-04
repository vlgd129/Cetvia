import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { createVerifiedQqEvents } from '../src/gateway/upstream-events.mjs';

const accountId = '9000';
const packet = message_id => ({ post_type: 'message', self_id: 9000, message_id, message: 'fixture-private-text' });

function fixture(t) {
  const source = new EventEmitter();
  const notifications = new EventEmitter();
  const calls = [], received = [], gaps = [];
  const client = {
    connectionGeneration: null,
    on(type, listener) {
      source.on(type, listener);
      return () => source.off(type, listener);
    },
    call(action, params, options) {
      const { promise, resolve, reject } = Promise.withResolvers();
      const request = { action, params, options, succeed: (user_id = 9000) => resolve({ user_id }),
        fail: (code = 'REQUEST_TIMEOUT') => reject(Object.assign(new Error('fixture-private-error'), { code })) };
      calls.push(request);
      notifications.emit('call', request);
      return promise;
    }
  };
  const events = createVerifiedQqEvents(client, accountId);
  events.subscribeEvents((event, generation) => received.push([event.message_id, generation]));
  events.subscribeGaps(gap => gaps.push(gap));
  t.after(() => events.close());
  return {
    events, calls, received, gaps, notifications,
    open(generation) { client.connectionGeneration = generation; source.emit('open'); },
    close(code) { client.connectionGeneration = null; source.emit('close', { code }); },
    emit(...packets) { for (const event of packets) source.emit('event', event); }
  };
}

test('transient verification failure backs off on the same connection and releases the backlog in order', async t => {
  const { events, calls, received, gaps, notifications, open, emit } = fixture(t);
  open(1);
  const first = events.verifyCurrentConnection();
  const verified = events.waitForVerification({ signal: AbortSignal.timeout(2000) });
  const cancel = new AbortController();
  const cancelled = events.waitForVerification({ signal: cancel.signal });
  cancel.abort();
  assert.equal(await cancelled, null);
  emit(packet(-1));
  assert.equal(events.verifyCurrentConnection(), first);
  calls[0].fail();
  assert.equal(await first, null);
  assert.equal(events.state().status, 'retrying');
  assert.equal(events.getVerifiedGeneration(), null);
  emit(packet(-2), { ...packet(-10), self_id: 9001 });
  assert.deepEqual(received, []);

  const [retry] = await once(notifications, 'call', { signal: AbortSignal.timeout(2000) });
  const pending = events.verifyCurrentConnection();
  assert.equal(retry.action, 'get_login_info');
  assert.equal(retry.options.connectionGeneration, 1);
  assert.equal(retry.options.timeoutMs, 5000);
  emit(packet(-3));
  retry.succeed();
  assert.equal(await pending, 1);
  assert.equal(await verified, 1);
  emit(packet(-4));
  assert.deepEqual(received, [[-1, 1], [-2, 1], [-3, 1], [-4, 1]]);
  assert.deepEqual(gaps, []);
  assert.deepEqual(events.state(), { status: 'verified', bufferedEvents: 0,
    counts: { attempts: 2, retries: 1, failures: 1, overflows: 0, droppedEvents: 0 } });
});

test('overflow marks the dropped backlog and successful verification resumes future events', async t => {
  const { events, calls, received, gaps, open, emit } = fixture(t);
  open(2);
  const pending = events.verifyCurrentConnection();
  emit(...Array.from({ length: 35 }, (_, index) => packet(index + 1)));
  assert.equal(events.getVerifiedGeneration(), null);
  assert.deepEqual(gaps, [{ reason: 'upstream-verification-overflow', droppedEvents: 33 }]);
  assert.deepEqual(events.state(), { status: 'verifying', bufferedEvents: 0,
    counts: { attempts: 1, retries: 0, failures: 0, overflows: 1, droppedEvents: 35 } });
  calls[0].succeed();
  assert.equal(await pending, 2);
  emit(packet(36));
  assert.deepEqual(received, [[36, 2]]);
  assert.doesNotMatch(JSON.stringify({ state: events.state(), gaps }), /9000|fixture-private/);
});

test('reconnect invalidates pending verification and the old buffered events are never replayed', async t => {
  const { events, calls, received, gaps, open, close, emit } = fixture(t);
  open(1);
  const first = events.verifyCurrentConnection();
  const ended = events.waitForVerification();
  emit(packet(-1));
  close();
  assert.equal(await ended, null);
  assert.equal(calls[0].options.signal.aborted, true);
  assert.deepEqual(gaps, [{ reason: 'upstream-verification-abandoned', droppedEvents: 1 }]);
  open(3);
  const current = events.verifyCurrentConnection();
  emit(packet(-2));
  calls[0].succeed();
  assert.equal(await first, null);
  assert.equal(events.getVerifiedGeneration(), null);
  assert.deepEqual(received, []);
  calls[1].succeed();
  assert.equal(await current, 3);
  assert.deepEqual(received, [[-2, 3]]);
});

test('a verified account mismatch fails closed and never retries that socket', async t => {
  const { events, calls, received, gaps, open, emit } = fixture(t);
  open(1);
  const pending = events.verifyCurrentConnection();
  emit(packet(-1));
  calls[0].succeed(9001);
  assert.equal(await pending, null);
  assert.equal(events.getVerifiedGeneration(), null);
  assert.equal(events.state().status, 'account-mismatch');
  assert.deepEqual(gaps, [{ reason: 'account-mismatch', droppedEvents: 1 }]);
  emit(packet(-2));
  assert.equal(await events.verifyCurrentConnection(), null);
  assert.equal(events.state().counts.retries, 0);
  assert.equal(events.state().counts.droppedEvents, 2);
  assert.deepEqual(received, []);
  assert.equal(calls.length, 1);
});

test('account drift remains visible after the pinned transport closes', async t => {
  const { events, calls, received, gaps, open, close, emit } = fixture(t);
  open(1);
  const pending = events.verifyCurrentConnection();
  emit(packet(-1));
  close('ACCOUNT_MISMATCH');
  calls[0].fail('ACCOUNT_MISMATCH');
  assert.equal(await pending, null);
  assert.equal(events.state().status, 'account-mismatch');
  assert.deepEqual(gaps, [{ reason: 'account-mismatch', droppedEvents: 1 }]);
  assert.deepEqual(received, []);
});
