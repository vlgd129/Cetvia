// 七层记忆表以 meow-memory 0.32.1 的 MIT schema 为基础。
// Copyright (c) 2026 Phant0Meow. See MEOW-MEMORY-LICENSE.txt.
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import memoryPaths from './memory-path.cjs';

const extraColumns = Object.freeze({
  soul: '',
  user: '',
  project: ', project TEXT NOT NULL, subcategory TEXT',
  fact: ', project TEXT',
  lesson: ', corrected INTEGER NOT NULL DEFAULT 0, project TEXT',
  topic: ', goal TEXT, project TEXT',
  rules: ', project TEXT',
});

export const memoryLevels = Object.freeze(Object.keys(extraColumns));
const levelsWithoutProject = new Set(['soul', 'user']);
const memoryId = /^[a-z0-9_-]{1,64}$/i;

const commonColumns = `
  id TEXT PRIMARY KEY,
  title TEXT,
  content TEXT NOT NULL,
  importance INTEGER NOT NULL DEFAULT 1,
  keywords TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  source_session TEXT,
  hit_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_accessed_at INTEGER
`;
const databaseId = 0x4354564d; // CTVM
const schemaVersion = 1;
const maxContentLength = 4000;
const maxTitleLength = 160;
const maxProjectLength = 128;
const maxQueryLength = 160;
const maxPageSize = 100;
const controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

const failure = code => Object.assign(new Error(code), { code });
const clean = value => value.replace(controlCharacters, '');

function existingFile(file) {
  try { return lstatSync(file); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function plainFile(file, required = false) {
  const stat = existingFile(file);
  if (!stat && !required) return null;
  if (!stat?.isFile() || stat.nlink !== 1 || path.relative(file, realpathSync.native(file))) {
    throw failure('CETVIA_MEMORY_PATH_INVALID');
  }
  return stat;
}

function databaseFile(local, databasePath) {
  if (typeof local !== 'string' || !path.isAbsolute(local)) throw failure('CETVIA_MEMORY_PATH_INVALID');
  const directory = path.resolve(local);
  if (path.basename(directory).toLowerCase() !== 'local' || !lstatSync(directory).isDirectory() ||
      path.relative(directory, realpathSync.native(directory))) throw failure('CETVIA_MEMORY_PATH_INVALID');

  const legacy = path.join(directory, 'memory.db');
  const profile = path.join(directory, 'desktop', 'profile', 'memory.db');
  const file = databasePath ?? memoryPaths.resolveCetviaMemoryPath({ local: directory });
  if (typeof file !== 'string' || ![legacy, profile].some(candidate => !path.relative(candidate, file))) {
    throw failure('CETVIA_MEMORY_PATH_INVALID');
  }
  const parent = path.dirname(file);
  if (!lstatSync(parent).isDirectory() || path.relative(parent, realpathSync.native(parent))) {
    throw failure('CETVIA_MEMORY_PATH_INVALID');
  }
  if (!plainFile(file)) {
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  plainFile(file, true);
  for (const suffix of ['-journal', '-wal', '-shm']) plainFile(file + suffix);
  return file;
}

function schemaState(db) {
  return {
    id: db.prepare('PRAGMA application_id').get().application_id,
    version: db.prepare('PRAGMA user_version').get().user_version,
  };
}

function requireSchema(db) {
  const { id, version } = schemaState(db);
  if (id !== databaseId || version !== schemaVersion) throw failure('CETVIA_MEMORY_DATABASE_INCOMPATIBLE');
}

function initialise(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const { id, version } = schemaState(db);
    if (id === 0 && version === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      for (const level of memoryLevels) {
        db.exec('CREATE TABLE ' + level + ' (' + commonColumns + extraColumns[level] + ')');
      }
      db.exec(`
        CREATE TABLE cetvia_memory_settings (id INTEGER PRIMARY KEY CHECK (id = 1),
          enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)));
        INSERT INTO cetvia_memory_settings VALUES (1, 0);
        PRAGMA application_id = ${databaseId};
        PRAGMA user_version = ${schemaVersion};
      `);
    } else {
      requireSchema(db);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function assertLevel(level) {
  if (!Object.hasOwn(extraColumns, level)) throw failure('CETVIA_MEMORY_LEVEL_INVALID');
}

function optionalText(value, max, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || value.length > max) throw failure('CETVIA_MEMORY_INPUT_INVALID');
  const text = clean(value).trim();
  if (required && !text) throw failure('CETVIA_MEMORY_INPUT_INVALID');
  return text || null;
}

function validateSelection(level, id) {
  assertLevel(level);
  if (typeof id !== 'string' || !memoryId.test(id)) throw failure('CETVIA_MEMORY_INPUT_INVALID');
}

function fromRow(row) {
  return {
    id: row.id,
    level: row.level,
    title: row.title && clean(row.title),
    content: clean(row.content),
    importance: row.importance,
    project: row.project && clean(row.project),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Older databases already have source_session. Only records tagged by the local
// chat runtime are conversation snapshots; arbitrary legacy session names stay opaque.
const originPrefix = 'cetvia-chat:v1:';
const starPrefix = 'cetvia-star:v1:';
const starKey = /^msg-[a-f0-9]{48}$/;
function validStarMessage(row) {
  return row && ['user', 'assistant'].includes(row.role) && Number.isSafeInteger(row.at) && row.at >= 0 &&
    typeof row.text === 'string' && row.text.trim().length > 0 && row.text.length <= 60000;
}
function validStarOrigin(value) {
  return value && starKey.test(value.key) && typeof value.stamp === 'string' && /^[a-f0-9-]{36}$/.test(value.stamp) &&
    Array.isArray(value.messages) && value.messages.length >= 1 && value.messages.length <= 2 &&
    value.messages.every(validStarMessage) && (value.messages.length === 1 ||
      (value.messages[0].role === 'user' && value.messages[1].role === 'assistant'));
}
function validOrigin(value) {
  const id = /^[A-Za-z0-9_-]{1,128}$/;
  const message = row => row && ['user', 'assistant'].includes(row.role) &&
    Number.isSafeInteger(row.at) && row.at > 0 && typeof row.text === 'string' &&
    row.text.trim().length > 0 && row.text.length <= 4000;
  return value && typeof value.sessionId === 'string' && id.test(value.sessionId) &&
    typeof value.requestId === 'string' && id.test(value.requestId) &&
    Number.isSafeInteger(value.seq) && value.seq >= 0 &&
    Array.isArray(value.messages) && value.messages.length > 0 && value.messages.length <= 3 &&
    value.messages.every(message) && value.messages.at(-1).role === 'user';
}

function readOrigin(serialized) {
  if (typeof serialized !== 'string' || serialized.length > 75000) return null;
  try {
    if (serialized.startsWith(starPrefix)) {
      const value = JSON.parse(serialized.slice(starPrefix.length));
      return validStarOrigin(value) ? value : null;
    }
    if (!serialized.startsWith(originPrefix)) return null;
    const value = JSON.parse(serialized.slice(originPrefix.length));
    return validOrigin(value) ? value : null;
  } catch { return null; }
}

export function createCetviaMemory({ local, databasePath }) {
  const file = databaseFile(local, databasePath);
  const empty = plainFile(file, true).size === 0;
  if (!empty) {
    const probe = new DatabaseSync(file, { readOnly: true, allowExtension: false });
    try { requireSchema(probe); }
    finally { probe.close(); }
  }
  const db = new DatabaseSync(file, { allowExtension: false });
  let closed = false;
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF');
    if (empty) initialise(db);
    else requireSchema(db);
  } catch (error) {
    db.close();
    throw error;
  }

  function assertOpen() {
    if (closed) throw failure('CETVIA_MEMORY_CLOSED');
  }

  function enabled() {
    assertOpen();
    return db.prepare('SELECT enabled FROM cetvia_memory_settings WHERE id = 1').get()?.enabled === 1;
  }

  function status() {
    const on = enabled();
    const counts = {};
    for (const level of memoryLevels) {
      counts[level] = on ? db.prepare('SELECT COUNT(*) AS count FROM ' + level + ' WHERE status = ?').get('active').count : 0;
    }
    return { enabled: on, count: Object.values(counts).reduce((sum, count) => sum + count, 0), counts };
  }

  function setEnabled(value) {
    assertOpen();
    if (typeof value !== 'boolean') throw failure('CETVIA_MEMORY_INPUT_INVALID');
    db.prepare('UPDATE cetvia_memory_settings SET enabled = ? WHERE id = 1').run(Number(value));
    return status();
  }

  function list({ level, project, query = '', limit = 50, offset = 0 } = {}) {
    const on = enabled();
    if (level !== undefined) assertLevel(level);
    const projectName = optionalText(project, maxProjectLength);
    if (typeof query !== 'string' || query.length > maxQueryLength ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > maxPageSize ||
        !Number.isSafeInteger(offset) || offset < 0) throw failure('CETVIA_MEMORY_INPUT_INVALID');
    const layers = Object.fromEntries(memoryLevels.map(layer => [layer, []]));
    if (!on) return { enabled: on, items: [], layers, total: 0 };

    const selected = level === undefined ? memoryLevels : [level];
    const sources = selected.map(layer => {
      const project = levelsWithoutProject.has(layer) ? 'NULL AS project' : 'project';
      return "SELECT '" + layer + "' AS level, id, title, content, importance, " + project +
        ', created_at, updated_at FROM ' + layer + " WHERE status = 'active'";
    }).join(' UNION ALL ');
    const filter = clean(query).trim();
    const matching = ' FROM (' + sources + ') WHERE (? IS NULL OR project = ?) AND ' +
      "(instr(lower(content), lower(?)) > 0 OR instr(lower(COALESCE(title, '')), lower(?)) > 0)";
    const filters = [projectName, projectName, filter, filter];
    const total = db.prepare('SELECT COUNT(*) AS count' + matching).get(...filters).count;
    const queryPage = 'SELECT level, id, substr(title, 1, ' + maxTitleLength + ') AS title, ' +
      'substr(content, 1, ' + maxContentLength + ') AS content, importance, ' +
      'substr(project, 1, ' + maxProjectLength + ') AS project, created_at, updated_at' + matching +
      ' ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?';
    const items = db.prepare(queryPage).all(...filters, limit, offset).map(fromRow);
    for (const item of items) layers[item.level].push(item);
    return { enabled: on, items, layers, total };
  }

  function remember({ level, content, title, project, importance = 1 }, origin) {
    if (!enabled()) throw failure('CETVIA_MEMORY_DISABLED');
    assertLevel(level);
    if (!Number.isInteger(importance) || importance < 1 || importance > 10) throw failure('CETVIA_MEMORY_INPUT_INVALID');
    const projectName = optionalText(project, maxProjectLength, level === 'project');
    if (projectName && levelsWithoutProject.has(level)) throw failure('CETVIA_MEMORY_INPUT_INVALID');
    const now = Date.now();
    const id = now.toString(36).padStart(9, '0') + '-' + randomUUID().replaceAll('-', '').slice(0, 26);
    const cleanTitle = optionalText(title, maxTitleLength);
    const cleanContent = optionalText(content, maxContentLength, true);
    const columns = projectName ? ', project' : '';
    const values = projectName ? ', ?' : '';
    const result = db.prepare('INSERT INTO ' + level +
      ' (id, title, content, importance, created_at, updated_at, source_session' + columns + ')' +
      ' SELECT ?, ?, ?, ?, ?, ?, ?' + values + ' WHERE (SELECT enabled FROM cetvia_memory_settings WHERE id = 1) = 1')
      .run(id, cleanTitle, cleanContent, importance, now, now, validOrigin(origin) ? originPrefix + JSON.stringify(origin) : null,
        ...(projectName ? [projectName] : []));
    if (result.changes !== 1) throw failure('CETVIA_MEMORY_DISABLED');
    return fromRow({ id, level, title: cleanTitle, content: cleanContent, importance, project: projectName,
      created_at: now, updated_at: now });
  }

  function read({ level, id }, { withOrigin = false } = {}) {
    validateSelection(level, id);
    if (!enabled()) throw failure('CETVIA_MEMORY_DISABLED');
    const project = levelsWithoutProject.has(level) ? 'NULL AS project' : 'project';
    const row = db.prepare('SELECT id, title, content, importance, ' + project +
      (withOrigin ? ', source_session' : '') + ', created_at, updated_at FROM ' + level + " WHERE id = ? AND status = 'active'").get(id);
    if (!row) return null;
    return { ...fromRow({ ...row, level }), ...(withOrigin ? { origin: readOrigin(row.source_session) } : {}) };
  }

  function update({ level, id, content, title, project, importance }, expectedUpdatedAt) {
    validateSelection(level, id);
    if (!enabled()) throw failure('CETVIA_MEMORY_DISABLED');
    const fields = [];
    const values = [];
    const add = (column, value) => { fields.push(column + ' = ?'); values.push(value); };
    if (content !== undefined) add('content', optionalText(content, maxContentLength, true));
    if (title !== undefined) add('title', optionalText(title, maxTitleLength));
    if (project !== undefined) {
      if (levelsWithoutProject.has(level)) throw failure('CETVIA_MEMORY_INPUT_INVALID');
      add('project', optionalText(project, maxProjectLength, level === 'project'));
    }
    if (importance !== undefined) {
      if (!Number.isInteger(importance) || importance < 1 || importance > 10) {
        throw failure('CETVIA_MEMORY_INPUT_INVALID');
      }
      add('importance', importance);
    }
    if (!fields.length) throw failure('CETVIA_MEMORY_INPUT_INVALID');
    if (expectedUpdatedAt !== undefined && !Number.isSafeInteger(expectedUpdatedAt)) throw failure('CETVIA_MEMORY_INPUT_INVALID');
    fields.push('updated_at = max(updated_at + 1, ?)');
    values.push(Date.now());
    const projectColumn = levelsWithoutProject.has(level) ? 'NULL AS project' : 'project';
    const row = db.prepare('UPDATE ' + level + ' SET ' + fields.join(', ') +
      " WHERE id = ? AND status = 'active' AND (SELECT enabled FROM cetvia_memory_settings WHERE id = 1) = 1" +
      (expectedUpdatedAt === undefined ? '' : ' AND updated_at = ?') +
      ' RETURNING id, title, content, importance, ' + projectColumn + ', created_at, updated_at')
      .get(...values, id, ...(expectedUpdatedAt === undefined ? [] : [expectedUpdatedAt]));
    if (!row && !enabled()) throw failure('CETVIA_MEMORY_DISABLED');
    return row ? fromRow({ ...row, level }) : null;
  }

  function remove({ level, ids }) {
    assertLevel(level);
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20 || new Set(ids).size !== ids.length) {
      throw failure('CETVIA_MEMORY_INPUT_INVALID');
    }
    for (const id of ids) validateSelection(level, id);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!enabled()) throw failure('CETVIA_MEMORY_DISABLED');
      const parameters = ids.map(() => '?').join(', ');
      const result = db.prepare('DELETE FROM ' + level + ' WHERE id IN (' + parameters +
        ") AND status = 'active'").run(...ids);
      if (result.changes !== ids.length) throw failure('CETVIA_MEMORY_ENTRY_NOT_FOUND');
      db.exec('COMMIT');
      return result.changes;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function close() {
    if (closed) return;
    db.close();
    closed = true;
  }

  function chatStarState(key) {
    if (!starKey.test(key)) throw failure('CETVIA_MEMORY_INPUT_INVALID');
    if (!enabled()) throw failure('CETVIA_MEMORY_DISABLED');
    const row = db.prepare('SELECT status, title, source_session, created_at, updated_at FROM fact WHERE id = ?').get(key);
    if (!row) return null;
    const origin = readOrigin(row.source_session);
    if (origin?.key !== key || row.status !== 'active') throw failure('CETVIA_STAR_CONFLICT');
    return { key: 'fact:' + key, title: row.title, stamp: origin.stamp, revision: row.updated_at,
      canUndo: row.created_at === row.updated_at, includesQuestion: origin.messages.length === 2 };
  }

  function saveChatStar({ key, title, messages, enableMemory = false }) {
    const origin = { key, stamp: randomUUID(), messages };
    if (!validStarOrigin(origin)) throw failure('CETVIA_MEMORY_INPUT_INVALID');
    const serialized = starPrefix + JSON.stringify(origin);
    if (serialized.length > 65536) throw failure('CETVIA_STAR_TOO_LONG');
    const name = optionalText(title, maxTitleLength, true);
    const text = messages.at(-1).text;
    const excerpt = text.length <= maxContentLength ? text : text.slice(0, maxContentLength - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…';
    const content = optionalText(excerpt, maxContentLength, true);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (enableMemory === true) db.prepare('UPDATE cetvia_memory_settings SET enabled = 1 WHERE id = 1').run();
      let state = chatStarState(key);
      if (!state) {
        const now = Date.now();
        db.prepare('INSERT INTO fact (id,title,content,created_at,updated_at,source_session) VALUES (?,?,?,?,?,?)')
          .run(key, name, content, now, now, serialized);
        state = chatStarState(key);
      }
      db.exec('COMMIT');
      return state;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function undoChatStar(key, stamp, revision) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const state = chatStarState(key);
      if (!state?.canUndo || state.stamp !== stamp || state.revision !== revision) throw failure('CETVIA_STAR_CONFLICT');
      db.prepare('DELETE FROM fact WHERE id = ?').run(key);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  return { status, setEnabled, list, remember, read, update, remove, chatStarState, saveChatStar, undoChatStar, close };
}
