import assert from 'node:assert/strict';
import test from 'node:test';
import { planPrivateReply } from '../src/channels/private-reply-plan.mjs';
import { Outbox } from '../src/storage/outbox.mjs';

const event = { post_type: 'message', message_type: 'private', self_id: 9000, user_id: 123,
  message_id: -7, message: 'fixture' };
const plan = (overrides = {}) => planPrivateReply({
  inboxEvent: event, provider: 'napcat', accountId: '9000', ownerPeerId: '123', replyText: '小鲸在。', ...overrides
});

test('plans an owner-only private reply as literal text and preserves the quoted signed ID', t => {
  const replyText = ' 小鲸在。[CQ:at,qq=123] ';
  const request = plan({ replyText, quote: true, inboxEvent: { ...event, message_id: '-9007199254740993' } });
  assert.deepEqual(request.params, {
    user_id: 123,
    message: [{ type: 'reply', data: { id: '-9007199254740993' } }, { type: 'text', data: { text: replyText } }]
  });
  assert.equal(request.action, 'send_private_msg');

  const outbox = new Outbox({ file: ':memory:', provider: 'napcat', accountId: '9000' });
  t.after(() => outbox.close());
  assert.equal(outbox.enqueue(request).status, 'pending');
  assert.deepEqual(outbox.enqueue(request).params, request.params);
  assert.equal(outbox.stats().pending, 1);
});

test('keeps the idempotency key stable across equivalent IDs and isolated across provider identities', () => {
  const { key, params } = plan();
  assert.match(key, /^private-reply:[a-f0-9]{64}$/);
  assert.deepEqual(params.message, [{ type: 'text', data: { text: '小鲸在。' } }]);
  assert.equal(plan({ replyText: '新的生成内容', inboxEvent: { ...event, message_id: '-7' } }).key, key);
  assert.notEqual(plan({ provider: 'snowluma' }).key, key);
  assert.notEqual(plan({ inboxEvent: { ...event, message_id: 7 } }).key, key);
  assert.notEqual(plan({ accountId: '9001', inboxEvent: { ...event, self_id: 9001 } }).key, key);
  assert.notEqual(plan({ ownerPeerId: '124', inboxEvent: { ...event, user_id: 124 } }).key, key);

  const largeOwner = '9007199254740993';
  assert.equal(plan({ ownerPeerId: largeOwner, inboxEvent: { ...event, user_id: largeOwner } }).params.user_id, largeOwner);
  assert.equal(plan({ inboxEvent: { ...event, user_id: undefined, sender: { user_id: 123 } } }).key, key);
});

test('validates the explicit private target using the provider’s packet layout', () => {
  const napcat = plan({ inboxEvent: { ...event, target_id: 123 } });
  assert.equal(napcat.key, plan().key);
  assert.equal(plan({ inboxEvent: { ...event, target_id: 9000 } }), null);

  const snowluma = plan({ provider: 'snowluma', inboxEvent: { ...event, target_id: 9000 } });
  assert.equal(snowluma.key, plan({ provider: 'snowluma' }).key);
  assert.equal(plan({ provider: 'snowluma', inboxEvent: { ...event, target_id: 123 } }), null);
});

test('does not plan a reply for mis-scoped or malformed packets', () => {
  const excluded = [
    null,
    { ...event, post_type: 'message_sent', user_id: 9000, target_id: 123 },
    { ...event, user_id: 9000, target_id: 123 },
    { ...event, user_id: 124 },
    { ...event, self_id: 9001 },
    { ...event, message_type: 'group', group_id: 8 },
    { ...event, sub_type: 'group' },
    { ...event, group_id: 8 },
    { ...event, target_id: 124 },
    { ...event, sender: { user_id: 124 } },
    { ...event, message_id: 0 },
    { ...event, message_id: 'opaque:id' },
    { ...event, message_id: Number.MAX_SAFE_INTEGER + 1 },
    { ...event, message_id: '-07' },
    { ...event, message: null },
  ];
  for (const inboxEvent of excluded) assert.equal(plan({ inboxEvent }), null);
});

test('rejects misconfigured owner replies with a code that omits private values', () => {
  assert.throws(() => plan({ provider: 'NapCat' }), { code: 'INVALID_REPLY_PROVIDER' });
  assert.throws(() => plan({ accountId: '09000' }), { code: 'INVALID_REPLY_ACCOUNT' });
  assert.throws(() => plan({ ownerPeerId: 9000 }), { code: 'INVALID_REPLY_OWNER' });
  assert.throws(() => plan({ ownerPeerId: Number.MAX_SAFE_INTEGER + 1 }), { code: 'INVALID_REPLY_OWNER' });
  assert.throws(() => plan({ quote: 'true' }), { code: 'INVALID_REPLY_QUOTE' });
  assert.throws(() => plan({ replyText: '  ' }), { code: 'INVALID_REPLY_TEXT' });
});
