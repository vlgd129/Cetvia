// 七层记忆表以 meow-memory 0.32.1 的 MIT schema 为基础。
// Copyright (c) 2026 Phant0Meow. See MEOW-MEMORY-LICENSE.txt.
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
  const file = databasePath ?? legacy;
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

  function remember({ level, content, title, project, importance = 1 }) {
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
      ' (id, title, content, importance, created_at, updated_at' + columns + ')' +
      ' SELECT ?, ?, ?, ?, ?, ?' + values + ' WHERE (SELECT enabled FROM cetvia_memory_settings WHERE id = 1) = 1')
      .run(id, cleanTitle, cleanContent, importance, now, now, ...(projectName ? [projectName] : []));
    if (result.changes !== 1) throw failure('CETVIA_MEMORY_DISABLED');
    return fromRow({ id, level, title: cleanTitle, content: cleanContent, importance, project: projectName,
      created_at: now, updated_at: now });
  }

  function read({ level, id }) {
    validateSelection(level, id);
    if (!enabled()) throw failure('CETVIA_MEMORY_DISABLED');
    const project = levelsWithoutProject.has(level) ? 'NULL AS project' : 'project';
    const row = db.prepare('SELECT id, title, content, importance, ' + project +
      ', created_at, updated_at FROM ' + level + " WHERE id = ? AND status = 'active'").get(id);
    return row ? fromRow({ ...row, level }) : null;
  }

  function update({ level, id, content, title, project, importance }) {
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
    add('updated_at', Date.now());
    const projectColumn = levelsWithoutProject.has(level) ? 'NULL AS project' : 'project';
    const row = db.prepare('UPDATE ' + level + ' SET ' + fields.join(', ') +
      " WHERE id = ? AND status = 'active' AND (SELECT enabled FROM cetvia_memory_settings WHERE id = 1) = 1" +
      ' RETURNING id, title, content, importance, ' + projectColumn + ', created_at, updated_at').get(...values, id);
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

  return { status, setEnabled, list, remember, read, update, remove, close };
}
