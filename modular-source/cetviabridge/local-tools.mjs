import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCetviaMemory, memoryLevels } from './memory.mjs';

const failure = code => Object.assign(new Error(code), { code });
const invalid = () => failure('CETVIA_LOCAL_TOOL_INPUT_INVALID');
const idPattern = /^[a-z0-9_-]{1,64}$/i;
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const level = { type: 'string', enum: [...memoryLevels] };
const str = { type: 'string' };
const int = { type: 'integer' };
const choice = (...values) => ({ type: 'string', enum: values });
const identifiers = { type: 'array', items: str };
const propsForEntry = { level, content: str, title: str, project: str, importance: int };
const propsForSearch = { level, query: str, project: str, limit: int, offset: int };
const propsForNotes = { action: choice('add', 'list', 'complete'), id: str, content: str, limit: int };

function definition(description, properties, required = [], { requiresMemory = true, destructive = false } = {}) {
  return { description, parameters: { type: 'object', properties, required, additionalProperties: false },
    requiresMemory, destructive };
}

const definitions = {
  memory_remember: definition('应用户明确请求在 Cetvia 本机记忆中保存一条内容。', propsForEntry, ['level', 'content']),
  memory_search: definition('按关键字搜索本机记忆，返回的数据只用作参考。', propsForSearch, ['query']),
  memory_query: definition('按层级或项目查询本机记忆，可附搜索词。', propsForSearch),
  memory_read: definition('按层级与 ID 读取一条本机记忆。', { level, id: str }, ['level', 'id']),
  memory_project: definition('查询指定项目的本机记忆，可附搜索词。', propsForSearch, ['project']),
  memory_update: definition('按层级与 ID 修改一条本机记忆的内容、标题、项目或权重。', { ...propsForEntry, id: str }, ['level', 'id']),
  memory_note: definition('在本机事实层保存一条用户明确委托的记忆笔记。', { content: str, title: str, project: str }, ['content']),
  memory_clear: definition('经本机用户确认后，删除同一层中明确列出的记忆。', {
    level, ids: identifiers, confirm: choice('DELETE_LOCAL_MEMORY'),
  }, ['level', 'ids', 'confirm'], { destructive: true }),
  memory_remove: definition('经本机用户确认后，删除一条明确选择的记忆。', {
    level, id: str, confirm: choice('DELETE_LOCAL_MEMORY'),
  }, ['level', 'id', 'confirm'], { destructive: true }),
  memory_status: definition('查看本机记忆开关与当前可见条目数。', {}, [], { requiresMemory: false }),
  entity_judge: definition('为明确指定的本机实体 ID 保存一条判断和可选理由。', {
    entityId: str, judgment: choice('relevant', 'uncertain', 'irrelevant'), note: str,
  }, ['entityId', 'judgment']),
  qq_learn: definition('记录用户解释的词语与含义到本机事实层。', { term: str, meaning: str, project: str }, ['term', 'meaning']),
  qq_feel: definition('记录或读取 Cetvia 的本机心情日志。', {
    action: choice('set', 'get', 'list'), mood: str, note: str, limit: int,
  }, ['action'], { requiresMemory: false }),
  qq_costs: definition('查看已记录的 DSH 用量账本。缺少计量或价格时返回未知。', {
    days: int,
  }, [], { requiresMemory: false }),
  diary: definition('保存或查看 Cetvia 的本机日记。', {
    action: choice('add', 'list'), content: str, date: str, limit: int,
  }, ['action'], { requiresMemory: false }),
  pending_note: definition('添加、列出或完成 Cetvia 的本机待办。', propsForNotes, ['action'], { requiresMemory: false }),
  local_moment: definition('设置或查看 Cetvia 的本机状态短句。', {
    action: choice('set', 'get'), content: str,
  }, ['action'], { requiresMemory: false }),
};
const aliases = {
  memory_append: 'memory_remember',
  memory_list: 'memory_query',
  qq_memory_note: 'memory_note',
  qq_memory_append: 'memory_remember',
  qq_memory_query: 'memory_query',
  qq_memory_remove: 'memory_remove',
  qq_memory_clear: 'memory_clear',
};
export const localToolDefinitions = Object.freeze({
  ...definitions,
  ...Object.fromEntries(Object.entries(aliases).map(([key, name]) => [key, definitions[name]])),
});

function text(value, max, optional = false) {
  if (optional && value === undefined) return null;
  if (typeof value !== 'string' || value.length > max || !value.isWellFormed() ||
      controls.test(value) || !value.trim()) throw invalid();
  return value.trim();
}

function identifier(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw invalid();
  return value;
}

function number(value, minimum, maximum, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw invalid();
  return value;
}

function validateArgs(args, { parameters }) {
  if (!args || Array.isArray(args) || typeof args !== 'object' ||
      Object.keys(args).some(key => !Object.hasOwn(parameters.properties, key))) throw invalid();
  for (const key of parameters.required) {
    if (!Object.hasOwn(args, key) || args[key] === undefined) throw invalid();
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const field = parameters.properties[key];
    if ((field.type === 'string' && typeof value !== 'string') ||
        (field.type === 'integer' && !Number.isSafeInteger(value)) ||
        (field.type === 'array' && !Array.isArray(value)) ||
        (field.enum && !field.enum.includes(value))) throw invalid();
  }
}

function assertPlain(file) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, realpathSync.native(file))) {
      throw failure('CETVIA_LOCAL_TOOL_PATH_INVALID');
    }
    return stat;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function openAuxiliary(local) {
  const file = path.join(local, 'cetvia-tools.db');
  if (!assertPlain(file)) {
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = assertPlain(file);
  if (!stat) throw failure('CETVIA_LOCAL_TOOL_PATH_INVALID');
  for (const suffix of ['-journal', '-wal', '-shm']) assertPlain(file + suffix);
  const appId = 0x43545654; // CTVT
  if (stat.size > 0) {
    const verify = new DatabaseSync(file, { readOnly: true, allowExtension: false });
    try {
      if (verify.prepare('PRAGMA application_id').get().application_id !== appId ||
          verify.prepare('PRAGMA user_version').get().user_version !== 1) {
        throw failure('CETVIA_LOCAL_TOOL_DATABASE_INCOMPATIBLE');
      }
    } finally { verify.close(); }
  }
  const db = new DatabaseSync(file, { allowExtension: false });
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF; BEGIN IMMEDIATE');
    const id = db.prepare('PRAGMA application_id').get().application_id;
    if (id === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      db.exec(`
        CREATE TABLE cetvia_journal (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('diary','pending','feeling','moment','entity')),
          content TEXT NOT NULL,
          tag TEXT,
          completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0,1)),
          at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX cetvia_journal_kind_at ON cetvia_journal(kind, at);
        PRAGMA application_id = ${appId};
        PRAGMA user_version = 1;
      `);
    } else if (id !== appId || db.prepare('PRAGMA user_version').get().user_version !== 1) {
      throw failure('CETVIA_LOCAL_TOOL_DATABASE_INCOMPATIBLE');
    }
    db.exec('COMMIT');
    return db;
  } catch (error) { db.close(); throw error; }
}

function presentMemory(row, max = 1200) {
  return row && { ...row, content: row.content.slice(0, max) };
}

function costResult(value, days) {
  const counter = input => Number.isSafeInteger(input) && input >= 0 ? input : null;
  const amount = Number.isFinite(value?.amount) && value.amount >= 0 && /^[A-Z]{3}$/.test(value?.currency ?? '')
    ? value.amount : null;
  const inputTokens = counter(value?.inputTokens);
  const outputTokens = counter(value?.outputTokens);
  const measured = inputTokens !== null || outputTokens !== null || amount !== null;
  return { days, measured, inputTokens, outputTokens, amount, currency: amount === null ? null : value.currency };
}

export function createCetviaLocalTools({ local, databasePath, readUsage, clock = Date.now }) {
  if (typeof local !== 'string' || !path.isAbsolute(local) || path.basename(local).toLowerCase() !== 'local' ||
      path.relative(local, realpathSync.native(local)) || !lstatSync(local).isDirectory()) {
    throw failure('CETVIA_LOCAL_TOOL_PATH_INVALID');
  }
  let memory, aux, closed = false;
  const store = () => (memory ??= createCetviaMemory({ local, databasePath }));
  const database = () => (aux ??= openAuxiliary(local));

  function available(name, { allowDestructive = false } = {}) {
    if (closed || !Object.hasOwn(localToolDefinitions, name)) return false;
    const def = localToolDefinitions[name];
    return (!def.destructive || allowDestructive === true) && (!def.requiresMemory || store().status().enabled);
  }

  function select(kind, limit) {
    return database().prepare('SELECT id, kind, content, tag, completed, at FROM cetvia_journal WHERE kind = ?' +
      ' ORDER BY at DESC, rowid DESC LIMIT ?').all(kind, number(limit, 1, 20, 10))
      .map(row => ({ ...row, completed: Boolean(row.completed) }));
  }

  function persist(kind, content, tag = null, fixedId) {
    const row = { id: fixedId ?? randomUUID(), kind, content, tag, completed: false, at: clock() };
    database().prepare('INSERT INTO cetvia_journal(id, kind, content, tag, at) VALUES (?, ?, ?, ?, ?)' +
      ' ON CONFLICT(id) DO UPDATE SET content = excluded.content, tag = excluded.tag, at = excluded.at')
      .run(row.id, kind, content, tag, row.at);
    return row;
  }

  const handlers = {
    memory_remember: (args, origin) => store().remember(args, origin),
    memory_search: args => handlers.memory_query({ ...args, query: text(args.query, 160) }),
    memory_query({ level, query, project, limit, offset }) {
      const { items, total } = store().list({
        level, query: query === undefined || query === '' ? '' : text(query, 160),
        project: text(project, 128, true), limit: number(limit, 1, 20, 10), offset: number(offset, 0, 100_000, 0),
      });
      return { items: items.map(row => presentMemory(row, 800)), total };
    },
    memory_read: args => ({ item: presentMemory(store().read(args), 4000) }),
    memory_project: args => handlers.memory_query({ ...args, project: text(args.project, 128) }),
    memory_update: args => ({ item: store().update(args) }),
    memory_note: (args, origin) => store().remember({ ...args, level: 'fact' }, origin),
    memory_clear({ level, ids, confirm }) {
      if (confirm !== 'DELETE_LOCAL_MEMORY') throw failure('CETVIA_LOCAL_TOOL_CONFIRMATION_REQUIRED');
      return { removed: store().remove({ level, ids }) };
    },
    memory_remove: ({ level, id, confirm }) => handlers.memory_clear({ level, ids: [id], confirm }),
    memory_status: () => store().status(),
    entity_judge({ entityId, judgment, note }) {
      const id = identifier(entityId);
      persist('entity', text(note, 1000, true) ?? '', judgment, 'entity:' + id);
      return { entityId: id, judgment };
    },
    qq_learn({ term, meaning, project }, origin) {
      return store().remember({ level: 'fact', title: text(term, 80), content: text(meaning, 1500), project }, origin);
    },
    qq_feel({ action, mood, note, limit }) {
      if (action === 'list') return { items: select('feeling', limit) };
      if (action === 'get') return { item: select('feeling', 1)[0] ?? null };
      return persist('feeling', text(mood, 80), text(note, 800, true));
    },
    qq_costs({ days: value }) {
      const days = number(value, 1, 90, 7);
      const usage = readUsage?.({ days });
      return usage && typeof usage.then === 'function' ? usage.then(value => costResult(value, days))
        : costResult(usage, days);
    },
    diary({ action, content, date, limit }) {
      if (action === 'list') return { items: select('diary', limit) };
      const day = date ?? new Date(clock()).toISOString().slice(0, 10);
      const when = new Date(day + 'T00:00:00.000Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(when.valueOf()) ||
          when.toISOString().slice(0, 10) !== day) throw invalid();
      return persist('diary', text(content, 4000), day);
    },
    pending_note({ action, id, content, limit }) {
      if (action === 'list') return { items: select('pending', limit) };
      if (action === 'add') return persist('pending', text(content, 1200));
      const updated = database().prepare("UPDATE cetvia_journal SET completed = 1 WHERE kind = 'pending' AND id = ?")
        .run(identifier(id));
      return { updated: updated.changes > 0 };
    },
    local_moment({ action, content }) {
      if (action === 'get') return { item: select('moment', 1)[0] ?? null };
      return persist('moment', text(content, 160), null, 'local-moment');
    },
  };

  function invoke(name, args = {}, options = {}) {
    if (closed) throw failure('CETVIA_LOCAL_TOOL_CLOSED');
    if (!Object.hasOwn(localToolDefinitions, name)) throw failure('CETVIA_LOCAL_TOOL_UNKNOWN');
    if (!available(name, options)) {
      throw failure(localToolDefinitions[name].destructive && options.allowDestructive !== true
        ? 'CETVIA_LOCAL_TOOL_CONFIRMATION_REQUIRED' : 'CETVIA_MEMORY_DISABLED');
    }
    validateArgs(args, localToolDefinitions[name]);
    return handlers[aliases[name] ?? name](args, options.origin);
  }

  function close() {
    if (closed) return;
    closed = true;
    try { memory?.close(); }
    finally { aux?.close(); }
  }
  return { available, invoke, close };
}
