// Read-only projection of Cetvia's seven-layer memory. Opening the star chart
// never migrates the database or creates the unrelated legacy starmap schema.
import { lstatSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const levels = Object.freeze(['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']);
const labels = { soul: '人格', user: '用户', project: '项目', fact: '事实', lesson: '经验', topic: '话题', rules: '规则' };
const databaseId = 0x4354564d;
const empty = () => ({ enabled: false, memories: [], messages: [], entities: [],
  stats: { ok: true, memories: 0, messages: 0, entities: 0, depth0: 0 } });
const failure = code => Object.assign(new Error(code), { code });
const previewLength = 240;
const catalogPageSize = 500;
const projectFor = level => level === 'soul' || level === 'user' ? 'NULL' : 'project';
const subjectFor = level => "COALESCE(NULLIF(" + projectFor(level) + ", ''), '" + labels[level] + "')";
const normalizeSearch = text => String(text ?? '').normalize('NFKC').toLowerCase();

function assertFile(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || path.relative(file, realpathSync.native(file))) {
    throw failure('CETVIA_STARMAP_DATABASE_PATH_INVALID');
  }
  return info;
}

function assertDatabase(file) {
  if (!path.isAbsolute(file) || path.basename(file).toLowerCase() !== 'memory.db') {
    throw failure('CETVIA_STARMAP_DATABASE_PATH_INVALID');
  }
  const info = assertFile(file);
  for (const suffix of ['-journal', '-wal', '-shm']) {
    try { assertFile(file + suffix); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return info;
}

function openDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000');
    const id = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (id !== databaseId || version !== 1) throw failure('CETVIA_STARMAP_DATABASE_INCOMPATIBLE');
    let lastQuery;
    let terms;
    db.function('starmap_matches', { deterministic: true }, (value, query) => {
      if (query !== lastQuery) {
        lastQuery = query;
        terms = JSON.parse(query);
      }
      const normalized = normalizeSearch(value);
      return terms.every(term => normalized.includes(term)) ? 1 : 0;
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function inSnapshot(db, read) {
  db.exec('BEGIN');
  try { return read(); }
  finally { db.exec('ROLLBACK'); }
}

function isEnabled(db) {
  return db.prepare('SELECT enabled FROM cetvia_memory_settings WHERE id=1').get()?.enabled === 1;
}

function memoryColumns(level, compact = false) {
  const contentColumns = compact
    ? "substr(content, 1, " + previewLength + ") AS content, length(content) > " + previewLength + " AS hasMoreContent"
    : "content";
  return "'" + level + "' AS level, id, title, importance, hit_count, created_at, updated_at, " +
    subjectFor(level) + " AS subject, (source_session GLOB 'cetvia-chat:v1:*' OR source_session GLOB 'cetvia-star:v1:*') AS hasOrigin, " + contentColumns;
}

function fromRow(row, compact = false) {
  return { id: row.level + ':' + row.id, ts: row.updated_at || row.created_at, scope: 'owner',
    subject: row.subject, content: String(row.content), title: row.title, level: row.level,
    importance: row.importance, hits: row.hit_count, depth: 0, ...(row.hasOrigin ? { hasOrigin: true } : {}),
    ...(compact ? { hasMoreContent: Boolean(row.hasMoreContent) } : {}) };
}

function groupsFromRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.name)) {
      groups.set(row.name, { scope: 'owner', name: row.name, facts: '', recent: '',
        current_status: '', judgment: '', fact_count: 0, updated_at: 0 });
    }
    const group = groups.get(row.name);
    group.fact_count += row.count;
    group.updated_at = Math.max(group.updated_at, row.ts);
  }
  return [...groups.values()];
}

function readPreviews(database, references) {
  const groups = new Map();
  for (const { level, id } of references) {
    if (!groups.has(level)) groups.set(level, []);
    groups.get(level).push(id);
  }
  const previews = new Map();
  for (const [level, ids] of groups) {
    const parameters = ids.map(() => '?').join(', ');
    const rows = database.prepare("SELECT " + memoryColumns(level, true) + " FROM " + level +
      " WHERE id IN (" + parameters + ")").all(...ids);
    for (const row of rows) {
      const preview = fromRow(row, true);
      previews.set(preview.id, preview);
    }
  }
  return references.map(({ level, id }) => previews.get(level + ':' + id));
}

export function readStarmapMemory(file, { limit = 500 } = {}) {
  assertDatabase(file);
  const db = openDatabase(file);
  try {
    if (!isEnabled(db)) return empty();
    const n = Number.isSafeInteger(limit) ? Math.max(1, Math.min(2000, limit)) : 500;
    const sources = levels.map(level => `SELECT '${level}' AS level, id, title, content, importance,
      hit_count, created_at, updated_at, (source_session GLOB 'cetvia-chat:v1:*' OR source_session GLOB 'cetvia-star:v1:*') AS hasOrigin, ${['soul', 'user'].includes(level) ? 'NULL' : 'project'} AS project
      FROM ${level} WHERE status='active'`).join(' UNION ALL ');
    const counts = db.prepare(`SELECT level, COUNT(*) AS count FROM (${sources}) GROUP BY level`).all();
    const rows = db.prepare(`SELECT * FROM (${sources}) ORDER BY updated_at DESC, level, id LIMIT ?`).all(n);
    const memories = rows.map(row => ({ id: row.level + ':' + row.id,
      ts: row.updated_at || row.created_at, scope: 'owner',
      subject: row.project || labels[row.level], content: String(row.content).slice(0, 4000),
      title: row.title, level: row.level, importance: row.importance, hits: row.hit_count, depth: 0,
      ...(row.hasOrigin ? { hasOrigin: true } : {}) }));
    const groups = new Map();
    for (const item of memories) {
      const key = item.scope + '\0' + item.subject;
      if (!groups.has(key)) groups.set(key, { scope: item.scope, name: item.subject,
        facts: '', recent: '', current_status: '', judgment: '', fact_count: 0, updated_at: 0 });
      const entity = groups.get(key);
      entity.fact_count++;
      entity.updated_at = Math.max(entity.updated_at, item.ts);
    }
    return { enabled: true, memories, messages: [], entities: [...groups.values()],
      stats: { ok: true, memories: counts.reduce((sum, row) => sum + row.count, 0),
        messages: 0, entities: groups.size, depth0: memories.length } };
  } finally { db.close(); }
}

// data_version is only comparable across reads on the same connection. Keep
// one read-only connection per service to skip unchanged catalog transfers.
export function createStarmapReader(file) {
  let db, identity, nonce, metadata;
  function connection() {
    const info = assertDatabase(file);
    const currentIdentity = info.dev + ':' + info.ino;
    if (!db || identity !== currentIdentity) {
      db?.close();
      db = undefined;
      db = openDatabase(file);
      identity = currentIdentity;
      nonce = randomUUID();
      metadata = undefined;
    }
    return db;
  }

  function readMetadata(database) {
    // Establish a read snapshot before checking the revision.
    const enabled = isEnabled(database);
    const revision = nonce + ':' + database.prepare('PRAGMA data_version').get().data_version;
    if (metadata?.revision === revision) return metadata;
    const categories = Object.fromEntries(levels.map(level => [level, 0]));
    const rows = [];
    if (enabled) {
      for (const level of levels) {
        const grouped = database.prepare("SELECT " + subjectFor(level) +
          " AS name, COUNT(*) AS count, MAX(COALESCE(NULLIF(updated_at, 0), created_at)) AS ts" +
          " FROM " + level + " WHERE status='active' GROUP BY 1").all();
        for (const group of grouped) {
          categories[level] += group.count;
          rows.push(group);
        }
      }
    }
    const entities = groupsFromRows(rows);
    const total = Object.values(categories).reduce((sum, count) => sum + count, 0);
    const stats = { ok: true, memories: total, messages: 0, entities: entities.length, depth0: total, categories };
    metadata = { revision, enabled, entities, stats, total };
    return metadata;
  }

  connection();
  return {
    catalog({ offset = 0, limit = catalogPageSize, revision, q = '' } = {}) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 ||
          typeof q !== 'string' || Array.from(q).length > 150) throw failure('CETVIA_STARMAP_QUERY_INVALID');
      const count = Math.min(catalogPageSize, limit);
      const terms = [...new Set(normalizeSearch(q).trim().split(/\s+/).filter(Boolean))];
      if (terms.length > 16) throw failure('CETVIA_STARMAP_QUERY_INVALID');
      const database = connection();
      return inSnapshot(database, () => {
        const current = readMetadata(database);
        const view = { enabled: current.enabled, memories: [], messages: [], stats: current.stats,
          page: { nextOffset: null, total: current.total, revision: current.revision } };
        if (offset === 0 && !terms.length && revision === current.revision) return { ...view, unchanged: true };
        if (!current.enabled || current.total === 0) return view;

        const searchTerms = terms.length ? JSON.stringify(terms) : '';
        const binds = searchTerms ? levels.map(() => searchTerms) : [];
        function fromSources(projection) {
          return levels.map(level => {
            const searchable = "COALESCE(title, '') || ' ' || " + subjectFor(level) + " || ' ' || content";
            const termsSql = terms.length ? " AND starmap_matches(" + searchable + ", ?) = 1" : "";
            return "SELECT " + projection(level) + " FROM " + level + " WHERE status='active'" + termsSql;
          }).join(' UNION ALL ');
        }
        if (offset < view.page.total || searchTerms) {
          // Sort lightweight keys and only read previews for the returned page.
          const sources = fromSources(level => "'" + level + "' AS level, id, updated_at");
          const projection = searchTerms ? "*, COUNT(*) OVER () AS matched" : "*";
          const rows = database.prepare("SELECT " + projection + " FROM (" + sources + ") ORDER BY updated_at DESC, level, id LIMIT ? OFFSET ?")
            .all(...binds, count, offset);
          if (searchTerms) {
            if (rows.length || offset === 0) view.page.total = rows[0]?.matched ?? 0;
            else {
              const totals = fromSources(() => 'COUNT(*) AS count');
              view.page.total = database.prepare("SELECT SUM(count) AS total FROM (" + totals + ")").get(...binds).total;
            }
          }
          view.memories = readPreviews(database, rows);
          if (offset + rows.length < view.page.total) view.page.nextOffset = offset + rows.length;
        }
        return view;
      });
    },
    detail(key) {
      const match = typeof key === 'string' && /^([a-z]+):([a-z0-9_-]{1,64})$/i.exec(key);
      if (!match || !levels.includes(match[1])) return null;
      const [, level, id] = match;
      const database = connection();
      return inSnapshot(database, () => {
        if (!isEnabled(database)) return null;
        const row = database.prepare("SELECT " + memoryColumns(level) + " FROM " + level + " WHERE id=? AND status='active'").get(id);
        return row ? fromRow(row) : null;
      });
    },
    entities() {
      const database = connection();
      return inSnapshot(database, () => readMetadata(database).entities);
    },
    close() {
      db?.close();
      db = undefined;
    },
  };
}
