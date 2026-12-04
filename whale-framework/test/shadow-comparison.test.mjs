import test from 'node:test';
import assert from 'node:assert/strict';
import { ShadowComparison, createObserverFilter } from '../src/channels/shadow-comparison.mjs';

const message = (id, text = 'fixture-private-text') => ({ self_id: 9000, post_type: 'message', message_type: 'private',
  user_id: 123, message_id: id, time: 1795600000, message: [{ type: 'text', data: { text } }] });
const create = extra => new ShadowComparison({ expectedSelfId: '9000', ...extra });

test('matches out-of-order traffic, canonicalizes field order and preserves duplicate occurrence counts', () => {
  const compare = create();
  compare.observe('legacy', message(-1)); compare.observe('legacy', message(-2)); compare.observe('legacy', message(-1));
  compare.observe('native', message(-2)); compare.observe('native', { ...Object.fromEntries(Object.entries(message(-1)).reverse()) });
  assert.equal(compare.summary().matched, 2); assert.equal(compare.summary().unmatched.legacy, 1);
  compare.observe('native', message(-1));
  assert.equal(compare.summary().matched, 3); assert.equal(compare.summary().trafficVerdict, 'matched-observed-samples');
});
test('same ID with different body is reported as a difference, never counted as a match', () => {
  const compare = create(); compare.observe('legacy', message(-1)); compare.observe('native', message(-1, 'changed'));
  assert.equal(compare.summary().different, 1); assert.equal(compare.summary().matched, 0);
});
test('heartbeat and per-connection lifecycle packets cannot masquerade as message parity', () => {
  const compare = create();
  for (const side of ['legacy', 'native']) {
    compare.observe(side, { post_type: 'meta_event', meta_event_type: 'lifecycle', self_id: 9000, time: side === 'legacy' ? 1 : 2 });
    compare.observe(side, { post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 9000, status: { online: true, good: true } });
  }
  assert.equal(compare.summary().matched, 0); assert.equal(compare.summary().trafficVerdict, 'insufficient-message-samples');
  assert.equal(compare.summary().received.native.heartbeats, 1);
});
test('bounded unmatched queues and account pinning report unusable observation', () => {
  const compare = create({ maxUnmatched: 1 }); compare.observe('legacy', message(1)); compare.observe('legacy', message(2));
  compare.observe('native', { ...message(1), self_id: 9999 });
  const result = compare.summary(); assert.equal(result.overflow, 1); assert.equal(result.accountMismatch, 1);
  assert.equal(result.trafficVerdict, 'differences-or-invalid-samples');
});
test('existing allow/deny policy filters private, group and self-sent messages without exposing IDs in reports', () => {
  const filter = createObserverFilter({ allow: { private: ['123'], groups: ['456'] }, deny: { groups: ['789'] } });
  const compare = create({ filter });
  assert.equal(filter(message(1)), true); assert.equal(filter({ ...message(1), user_id: 555 }), false);
  assert.equal(filter({ ...message(1), user_id: 9000, target_id: '123' }), true);
  assert.equal(filter({ ...message(1), message_type: 'group', group_id: 456 }), true);
  assert.equal(filter({ ...message(1), message_type: 'group', group_id: 789 }), false);
  assert.equal(createObserverFilter({})(message(1)), false);
  compare.observe('legacy', { ...message(1), user_id: 555 });
  assert.equal(compare.summary().received.legacy.filtered, 1);
  const output = JSON.stringify(compare.summary()); assert.ok(!output.includes('fixture-private-text')); assert.ok(!output.includes('9000'));
});
test('unknown/unsafe identity samples are rejected and summary snapshots cannot mutate comparator state', () => {
  const compare = create(); compare.observe('native', message(9007199254740992));
  assert.equal(compare.summary().received.native.invalid, 1);
  const summary = compare.summary(); summary.received.native.invalid = 999;
  assert.equal(compare.summary().received.native.invalid, 1);
});
