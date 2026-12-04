import { createHash } from 'node:crypto';

export function createQqLocalState(database, { accountId, groups, peers, clock = Date.now }) {
  const knownGroups = new Set(groups), knownPeers = new Set(peers);
  database.exec(`
    CREATE TABLE IF NOT EXISTS cetvia_qq_unread (
      account TEXT, scope TEXT, message TEXT, sequence INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(account, scope, message)) STRICT;
    CREATE TABLE IF NOT EXISTS cetvia_qq_cursor (
      account TEXT, scope TEXT, sequence INTEGER NOT NULL, PRIMARY KEY(account, scope)) STRICT;
    CREATE TABLE IF NOT EXISTS cetvia_qq_audit (
      id INTEGER PRIMARY KEY, account TEXT NOT NULL, at INTEGER NOT NULL, action TEXT NOT NULL,
      outcome TEXT NOT NULL, request_hash TEXT) STRICT;
  `);
  const insert = database.prepare(`INSERT INTO cetvia_qq_unread(account,scope,message,sequence,at)
    SELECT ?,?,?,COALESCE(MAX(sequence),0)+1,? FROM cetvia_qq_unread WHERE account=? AND scope=?
    ON CONFLICT(account,scope,message) DO NOTHING`);
  const trim = database.prepare(`DELETE FROM cetvia_qq_unread WHERE account=? AND scope=? AND sequence < (
    SELECT MAX(sequence)-499 FROM cetvia_qq_unread WHERE account=? AND scope=?)`);
  const cursor = database.prepare('SELECT sequence FROM cetvia_qq_cursor WHERE account=? AND scope=?');
  const find = database.prepare('SELECT sequence FROM cetvia_qq_unread WHERE account=? AND scope=? AND message=?');
  const recent = database.prepare(`SELECT message AS messageId, at FROM cetvia_qq_unread
    WHERE account=? AND scope=? AND sequence > ? ORDER BY sequence DESC LIMIT 100`);
  const unreadCount = database.prepare(`SELECT COUNT(*) AS total FROM cetvia_qq_unread
    WHERE account=? AND scope=? AND sequence > ?`);
  const advance = database.prepare(`INSERT INTO cetvia_qq_cursor VALUES (?,?,?) ON CONFLICT(account,scope)
    DO UPDATE SET sequence=MAX(sequence,excluded.sequence)`);
  const log = database.prepare('INSERT INTO cetvia_qq_audit(account,at,action,outcome,request_hash) VALUES (?,?,?,?,?)');
  const logs = database.prepare(`SELECT at,action,outcome,request_hash AS requestHash FROM cetvia_qq_audit
    WHERE account=? ORDER BY id DESC LIMIT ?`);

  function scope(kind, id) {
    if (!(kind === 'group' ? knownGroups : knownPeers).has(id)) {
      throw Object.assign(new Error('CETVIA_QQ_SCOPE_DENIED'), { code: 'CETVIA_QQ_SCOPE_DENIED' });
    }
    return kind + ':' + id;
  }

  function audit(action, outcome, key) {
    log.run(accountId, clock(), action, outcome, key ? createHash('sha256').update(key).digest('hex') : null);
  }

  return {
    observe(packet) {
      if (packet?.post_type !== 'message' || String(packet.self_id) !== accountId ||
          !['private', 'group'].includes(packet.message_type)) return;
      const sender = String(packet.user_id ?? packet.sender?.user_id ?? '');
      const group = packet.message_type === 'group';
      const target = group ? String(packet.group_id ?? '') : sender;
      const id = String(packet.message_id ?? '');
      if (sender === accountId || !/^[1-9]\d{0,15}$/.test(sender) || !/^-?[1-9]\d{0,31}$/.test(id) ||
          (packet.sender?.user_id != null && String(packet.sender.user_id) !== sender) ||
          (!group && (packet.group_id != null || packet.sub_type === 'group')) ||
          !(group ? knownGroups : knownPeers).has(target)) return;
      const key = scope(packet.message_type, target);
      insert.run(accountId, key, id, clock(), accountId, key);
      trim.run(accountId, key, accountId, key);
    },
    getUnread({ kind, id }) {
      const key = scope(kind, id);
      const position = cursor.get(accountId, key)?.sequence ?? 0;
      return { source: 'cetvia-local', messages: recent.all(accountId, key, position),
        total: unreadCount.get(accountId, key, position).total };
    },
    markRead({ kind, id, messageId, key }) {
      const target = scope(kind, id);
      const position = find.get(accountId, target, messageId)?.sequence;
      if (position === undefined) throw Object.assign(new Error('CETVIA_QQ_MESSAGE_NOT_TRACKED'), { code: 'CETVIA_QQ_MESSAGE_NOT_TRACKED' });
      advance.run(accountId, target, position);
      audit('markRead', 'applied', key);
      return { source: 'cetvia-local', applied: true, messageId };
    },
    audit,
    logs(limit = 50) { return logs.all(accountId, limit); },
  };
}
