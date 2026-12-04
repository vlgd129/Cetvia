import { createHash } from 'node:crypto';
import { oneBotInboxScope } from '../storage/inbox.mjs';

const QQ_ID = /^[1-9][0-9]{0,31}$/;
const MESSAGE_ID = /^-?[1-9][0-9]{0,31}$/;
const PROVIDER = /^[a-z][a-z0-9-]{0,63}$/;

function qqId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && QQ_ID.test(value) ? value : null;
}

function invalid(code) {
  return Object.assign(new TypeError(code), { code });
}

// Takes a live packet. A caller reading from Inbox must first exclude history
// and conflicted rows and match the provider to both ledgers.
export function planPrivateReply({ inboxEvent, provider, accountId, ownerPeerId, replyText, quote = false } = {}) {
  if (typeof provider !== 'string' || !PROVIDER.test(provider)) throw invalid('INVALID_REPLY_PROVIDER');
  const account = qqId(accountId);
  const owner = qqId(ownerPeerId);
  if (!account) throw invalid('INVALID_REPLY_ACCOUNT');
  if (!owner || owner === account) throw invalid('INVALID_REPLY_OWNER');
  if (typeof quote !== 'boolean') throw invalid('INVALID_REPLY_QUOTE');

  if (inboxEvent?.post_type !== 'message' || inboxEvent.message_type !== 'private'
      || inboxEvent.group_id != null || inboxEvent.sub_type === 'group') return null;
  let identity;
  try {
    identity = oneBotInboxScope(inboxEvent);
  } catch (error) {
    if (error?.code === 'INVALID_EVENT') return null;
    throw error;
  }

  if (identity.direction !== 'inbound' || identity.accountId !== account || identity.scope !== `private:${owner}`
      || !MESSAGE_ID.test(identity.messageId)) return null;
  if (inboxEvent.sender?.user_id != null && qqId(inboxEvent.sender.user_id) !== owner) return null;
  // NapCat uses the conversation peer as target_id on inbound private packets.
  const expectedTarget = provider === 'napcat' ? owner : account;
  if (inboxEvent.target_id != null && qqId(inboxEvent.target_id) !== expectedTarget) return null;
  if (typeof replyText !== 'string' || !replyText.trim()) throw invalid('INVALID_REPLY_TEXT');

  // A provider's message ID only identifies a message within that provider.
  const digest = createHash('sha256')
    .update(JSON.stringify([provider, account, identity.scope, identity.messageId]))
    .digest('hex');
  const message = [];
  if (quote) message.push({ type: 'reply', data: { id: identity.messageId } });
  message.push({ type: 'text', data: { text: replyText } });
  const numericOwner = Number(owner);
  return {
    key: `private-reply:${digest}`,
    action: 'send_private_msg',
    params: { user_id: Number.isSafeInteger(numericOwner) ? numericOwner : owner, message }
  };
}
