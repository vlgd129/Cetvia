import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withWriteTransaction } from '../storage/message-database.mjs';

const APPLICATION_ID = 0x57484348;
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_REPLY_CHARS = 8000;

export class Conversation {
  #db;

  constructor(file) {
    if (file !== ':memory:' && !path.isAbsolute(file)) throw new TypeError('聊天数据库需要绝对路径。');
    this.#db = new DatabaseSync(file);
    try {
      this.#db.exec('PRAGMA busy_timeout = 3000');
      withWriteTransaction(this.#db, () => {
        const applicationId = this.#db.prepare('PRAGMA application_id').get().application_id;
        if (applicationId === APPLICATION_ID) return;
        const version = this.#db.prepare('PRAGMA user_version').get().user_version;
        if (applicationId || version || this.#db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
          throw new Error('此文件不是 Cetvia 本地聊天数据库。');
        }
        this.#db.exec(`
          PRAGMA application_id = ${APPLICATION_ID};
          CREATE TABLE chat_session (id INTEGER PRIMARY KEY, active INTEGER NOT NULL) STRICT;
          INSERT INTO chat_session VALUES (1, 1);
          CREATE TABLE chat_turn (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session INTEGER NOT NULL,
            message TEXT NOT NULL,
            reply TEXT NOT NULL,
            sent_at INTEGER NOT NULL,
            replied_at INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX chat_turn_session ON chat_turn(session, id);
        `);
      });
      this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL');
    } catch (error) { this.#db.close(); throw error; }
  }

  session() {
    return this.#db.prepare('SELECT active FROM chat_session WHERE id = 1').get().active;
  }

  turns(session, limit = 50) {
    return this.#db.prepare(`SELECT id, message, reply, sent_at AS sentAt, replied_at AS repliedAt
      FROM chat_turn WHERE session = ? ORDER BY id DESC LIMIT ?`).all(session, limit).reverse();
  }

  messages(session = this.session()) {
    return this.turns(session).flatMap(turn => [
      { id: `${turn.id}-user`, role: 'user', content: turn.message, createdAt: turn.sentAt },
      { id: `${turn.id}-assistant`, role: 'assistant', content: turn.reply, createdAt: turn.repliedAt }
    ]);
  }

  save({ session, message, reply, sentAt, repliedAt = Date.now() }) {
    return withWriteTransaction(this.#db, () => {
      if (session !== this.session()) return false;
      this.#db.prepare('INSERT INTO chat_turn (session, message, reply, sent_at, replied_at) VALUES (?, ?, ?, ?, ?)')
        .run(session, message, reply, sentAt, repliedAt);
      return true;
    });
  }

  newSession() {
    this.#db.prepare('UPDATE chat_session SET active = active + 1 WHERE id = 1').run();
  }

  close() { this.#db.close(); }
}
