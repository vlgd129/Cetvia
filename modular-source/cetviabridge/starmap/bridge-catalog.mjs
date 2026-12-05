import { randomUUID } from 'node:crypto';

const pageSize = 500;
const previewLength = 240;
const memoryColumns = 'id, ts, scope, subject, importance, hits, depth';
const badRequest = message => Object.assign(new Error(message), { statusCode: 400 });

function nonnegativeInt(value, fallback) {
  if (value === null || value === undefined) return fallback;
  const number = Number(value);
  if (!/^\d{1,16}$/.test(String(value)) || !Number.isSafeInteger(number)) {
    throw badRequest('分页参数无效。');
  }
  return number;
}

export function starmapMemoryId(value) {
  const id = nonnegativeInt(value, 0);
  if (!id) throw badRequest('记忆编号无效。');
  return id;
}

export function starmapCatalogParams(searchParams) {
  const offset = nonnegativeInt(searchParams.get('offset'), 0);
  const limit = Math.max(1, Math.min(pageSize, nonnegativeInt(searchParams.get('limit'), pageSize)));
  const revision = searchParams.get('revision') || '';
  if (revision && !/^[a-zA-Z0-9:._-]{1,128}$/.test(revision)) throw badRequest('目录版本无效。');
  const q = (searchParams.get('q') || '').trim();
  if (Array.from(q).length > 150) throw badRequest('搜索词最多 150 字。');
  return { offset, limit, revision, q };
}

/** Uses only read statements. The caller owns the persistent SQLite connection. */
export function createBridgeStarmapCatalog(db) {
  const epoch = randomUUID();
  const dataVersion = db.prepare('PRAGMA data_version');
  const localChanges = db.prepare('SELECT total_changes() AS n');
  const memory = db.prepare('SELECT ' + memoryColumns + ', content FROM memories WHERE id = ?');
  const countMemories = db.prepare('SELECT COUNT(*) AS n, COUNT(CASE WHEN depth=0 THEN 1 END) AS depth0 FROM memories');
  const countMessages = db.prepare('SELECT COUNT(*) AS n, MAX(ts) AS newest FROM messages');
  const originTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cetvia_chat_stars'");
  const queries = new Map();
  let cachedStats;

  function version() {
    // data_version changes for commits made by another connection. total_changes
    // also covers writes made through the bridge's own connection.
    return epoch + ':' + dataVersion.get().data_version + ':' + localChanges.get().n;
  }

  function stats(revision) {
    if (cachedStats?.revision === revision) return cachedStats.stats;
    const rows = countMemories.get();
    const messages = countMessages.get();
    const value = { ok: true, memories: rows.n, depth0: rows.depth0, messages: messages.n, lastMessageAt: messages.newest ?? 0 };
    cachedStats = { revision, stats: value };
    return value;
  }

  function statements(termCount, hasOriginTable) {
    const key = termCount + ':' + hasOriginTable;
    if (queries.has(key)) return queries.get(key);
    const hasOrigin = hasOriginTable
      ? "memories.scope='owner' AND EXISTS (SELECT 1 FROM cetvia_chat_stars WHERE memory_id=memories.id)"
      : '0';
    const terms = Array(termCount).fill("(instr(lower(coalesce(subject,'')), lower(?)) > 0 OR instr(lower(content), lower(?)) > 0)");
    const filter = terms.length ? ' WHERE ' + terms.join(' AND ') : '';
    const value = {
      page: db.prepare(`SELECT ${memoryColumns}, substr(content, 1, ${previewLength}) AS content,
        length(content) > ${previewLength} AS hasMoreContent, ${hasOrigin} AS hasOrigin
        FROM memories${filter} ORDER BY id DESC LIMIT ? OFFSET ?`),
      count: termCount ? db.prepare('SELECT COUNT(*) AS n FROM memories' + filter) : null,
    };
    queries.set(key, value);
    return value;
  }

  function catalog({ offset = 0, limit = pageSize, revision = '', q = '' } = {}) {
    const terms = q ? q.split(/\s+/u).filter(Boolean) : [];
    if (terms.length > 16) throw badRequest('搜索最多支持 16 个关键词。');
    const bindings = terms.flatMap(term => [term, term]);
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = version();
      const counts = stats(current);
      const sql = statements(terms.length, Boolean(originTable.get()));
      const total = sql.count?.get(...bindings).n ?? counts.memories;
      // Conditional requests compare a base catalogue revision. A filtered
      // query always returns results, so changing q cannot reuse a stale view.
      const unchanged = offset === 0 && !q && revision === current;
      const rows = unchanged || offset >= total ? [] : sql.page.all(...bindings, limit, offset).map(row => ({
        ...row, hasMoreContent: Boolean(row.hasMoreContent), hasOrigin: Boolean(row.hasOrigin),
      }));
      if (current !== version()) continue;
      const nextOffset = !unchanged && offset + rows.length < total ? offset + rows.length : null;
      return {
        ok: true, memories: rows, messages: [], stats: counts,
        page: { nextOffset, total, revision: current }, ...(unchanged ? { unchanged: true } : {}),
      };
    }
    throw Object.assign(new Error('记忆正在更新，请重新读取目录。'), { statusCode: 409 });
  }

  function entity({ scope, name }) {
    return db.prepare('SELECT scope, name, facts, current_status, judgment, fact_count, updated_at FROM entities WHERE scope=? AND name=?').get(scope, name) ?? null;
  }

  function entities(scope) {
    const columns = 'scope, name, facts, current_status, judgment, fact_count, updated_at';
    return scope ? db.prepare(`SELECT ${columns} FROM entities WHERE scope=? ORDER BY fact_count DESC, updated_at DESC`).all(scope)
      : db.prepare(`SELECT ${columns} FROM entities ORDER BY fact_count DESC, updated_at DESC`).all();
  }

  return Object.freeze({ catalog, memory: id => memory.get(starmapMemoryId(id)) ?? null, entity, entities });
}
