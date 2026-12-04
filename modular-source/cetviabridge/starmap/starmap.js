// 记忆星图：本地记忆底账 + 分层召回（借鉴 MemoryConstellations 与「文件夹下沉」思路）。
//
// 三层时间尺度：
//   depth 0 —— 最亮、每轮常驻注入（最多 2 条）：想起来次数最多、最重要的
//   depth 1 —— 按话题检索命中才出现
//   depth 2 —— 更深处，需要更明确的线索
//   depth 3 —— 沉底：只有主动 search / 翻旧账才会看到，永不删除
//
// 用进废退：
//   被召回到 → hits+1 且 depth-1（往上浮一层）
//   每周「全体下沉」一次：hits 不够的 depth+1（封顶 3）
//
// 存储：SQLite（原文 messages / 事实 memories）+ FTS5 中文二字切片。

import fs from 'node:fs';
import { embed as embEmbed, fromBlob as embFromBlob, toBlob as embToBlob, cosine as embCosine } from './embed.js';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db = null;
let dbPath = '';

const DAY = 24 * 3600 * 1000;
const WEEK = 7 * DAY;
const MAX_DEPTH = 3;

export function tokensOf(text) {
  const s = String(text ?? '');
  const out = new Set();
  for (const m of s.matchAll(/[A-Za-z0-9_]{2,}/g)) out.add(m[0].toLowerCase());
  const cjk = s.replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i + 2 <= cjk.length; i += 1) out.add(cjk.slice(i, i + 2));
  return [...out];
}

function addColumnIfMissing(table, column, ddl) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  } catch {}
}

export function initStarmap(file) {
  dbPath = file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      scope TEXT NOT NULL,
      chat_key TEXT NOT NULL,
      role TEXT NOT NULL,
      sender_id TEXT,
      sender_name TEXT,
      text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_scope_ts ON messages(scope, ts DESC);
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(tokens, tokenize='unicode61');

    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      scope TEXT NOT NULL,
      subject TEXT,
      content TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 1,
      last_hit_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_memories_scope ON memories(scope);
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(tokens, tokenize='unicode61');

    -- EMBED_V1（2026-11-23）：本地语义向量。content 用于判断是否需要重算。
    CREATE TABLE IF NOT EXISTS memory_vectors (
      memory_id INTEGER PRIMARY KEY,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL,
      content_hash TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- 叙事层：把同一个主体、同一段时间里散落的事实合成一段「那段时间发生了什么」
    CREATE TABLE IF NOT EXISTS episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      scope TEXT NOT NULL,
      subject TEXT,
      text TEXT NOT NULL,
      fact_ids TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_episodes_scope ON episodes(scope, ts DESC);
    CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(tokens, tokenize='unicode61');

    -- 实体层（星座）：每个「关于谁/什么」都有一条，三字段 = 事实 / 最近动态 / 我的判断
    CREATE TABLE IF NOT EXISTS entities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      name TEXT NOT NULL,
      facts TEXT NOT NULL DEFAULT '',
      current_status TEXT NOT NULL DEFAULT '',
      judgment TEXT NOT NULL DEFAULT '',
      fact_count INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE(scope, name)
    );
  `);
  addColumnIfMissing('memories', 'hits', 'hits INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('memories', 'depth', 'depth INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('memories', 'last_sink_at', 'last_sink_at INTEGER NOT NULL DEFAULT 0');
  return db;
}

export function recordMessage({ ts, scope, chatKey, role = 'user', senderId = '', senderName = '', text }) {
  if (!db) return 0;
  const body = String(text ?? '').trim();
  if (!body) return 0;
  const info = db.prepare(
    `INSERT INTO messages(ts, scope, chat_key, role, sender_id, sender_name, text) VALUES (?,?,?,?,?,?,?)`
  ).run(Number(ts) || Date.now(), String(scope || 'owner'), String(chatKey || ''), String(role), String(senderId ?? ''), String(senderName ?? ''), body);
  const id = Number(info.lastInsertRowid);
  db.prepare(`INSERT INTO messages_fts(rowid, tokens) VALUES (?, ?)`).run(id, tokensOf(body).join(' '));
  return id;
}

/**
 * PEOPLE_DECAY_V1：按人遗忘 —— 记忆的衰减速度取决于「这段记忆跟谁有关」。
 *
 * 从 AstrBot「我会牢牢记住你」借来的那一层：在乎的人淡得慢（分量高 → 权重高），
 * 只聊过几句的人很快变模糊。我们原来所有人共用一条艾宾浩斯曲线，
 * 结果「主人说的」和「群里随口一句」以同样的速度变淡。
 *
 * 这里只存一个解析函数（bridge 启动时注入），不直接 import people.js ——
 * starmap 是纯存储层，不该知道"谁是主人"。
 */
let personWeightResolver = null;
export function setPersonWeightResolver(fn) { personWeightResolver = typeof fn === 'function' ? fn : null; }

function personFactor(m) {
  if (!personWeightResolver) return 1;
  try {
    const w = Number(personWeightResolver(m.scope, m.subject));
    if (!Number.isFinite(w)) return 1;
    // 0–100 映射到 0.82–1.30：分量 30（陌生人）≈0.94、50 中性 1.06、80 主人 1.25。
    // **上下夹紧**：不能让"我喜欢他"盖过"这条记忆是否相关"。
    return Math.max(0.82, Math.min(1.30, 0.82 + (w / 100) * 0.48));
  } catch { return 1; }
}

export function rememberFact({ ts, scope, subject = '', content, importance = 2 }) {
  if (!db) return 0;
  const body = String(content ?? '').trim();
  if (!body) return 0;
  const dup = db.prepare(`SELECT id FROM memories WHERE scope = ? AND content = ? LIMIT 1`).get(String(scope || 'owner'), body);
  if (dup) {
    db.prepare(`UPDATE memories SET ts = ? WHERE id = ?`).run(Date.now(), dup.id);
    return Number(dup.id);
  }
  const info = db.prepare(
    `INSERT INTO memories(ts, scope, subject, content, importance, hits, depth) VALUES (?,?,?,?,?,0,0)`
  ).run(Number(ts) || Date.now(), String(scope || 'owner'), String(subject ?? ''), body, Number(importance) || 1);
  const id = Number(info.lastInsertRowid);
  db.prepare(`INSERT INTO memories_fts(rowid, tokens) VALUES (?, ?)`).run(id, tokensOf(body).join(' '));
  return id;
}

function ftsQuery(text) {
  const toks = tokensOf(text);
  if (!toks.length) return '';
  return toks.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

// MEM_PARAMS：控制台「参数页」里记忆组的 7 项真正接进行为（2026-11-02）
const MEM_PARAMS = {
  forgetHalfLifeDays: 90,
  recallDecayWeight: 1.47,
  oldMemoryBoost: 1.6,
  moodMemoryBoost: 1.35,
  moodMemorySuppress: 0.7
};
let RECALL_MOOD = 55;
export function setMemoryParams(patch = {}) {
  if (!patch || typeof patch !== 'object') return;
  for (const k of Object.keys(MEM_PARAMS)) {
    const v = Number(patch[k]);
    if (Number.isFinite(v) && v > 0) MEM_PARAMS[k] = v;
  }
}
export function setRecallMood(mood) {
  const v = Number(mood);
  if (Number.isFinite(v)) RECALL_MOOD = Math.max(0, Math.min(100, v));
}
export function getMemoryParams() { return { ...MEM_PARAMS, mood: RECALL_MOOD }; }

function recencyWeight(ts) {
  const age = Math.max(0, Date.now() - Number(ts || 0));
  const halfLife = Math.max(1, MEM_PARAMS.forgetHalfLifeDays) * DAY;
  return 0.45 + 0.55 * Math.exp(-Math.LN2 * age / halfLife);
}

// 召回一次 = 复习一次：hits+1、往上浮一层。
function touchMemory(id) {
  try {
    db.prepare(`UPDATE memories SET hits = hits + 1, depth = MAX(0, depth - 1), last_hit_at = ? WHERE id = ?`).run(Date.now(), id);
  } catch {}
}


// 召回权限：可引用 / 需谨慎 / 仅联想（确定性规则，不交给模型判断）
// 依据：天数、命中次数、下沉深度。双通道（事实+原话都命中）时放宽一档。
function recallPermission(m, dualChannel = false) {
  const ageDays = Math.max(0, (Date.now() - Number(m.ts || Date.now())) / 86400000);
  const hits = Number(m.hits || 0);
  const depth = Number(m.depth || 0);
  if (ageDays > 90 || depth >= 3) return 'associate';
  if (dualChannel && ageDays <= 30) return 'cite';
  if (ageDays <= 30 && (hits >= 1 || depth === 0)) return 'cite';
  if (ageDays <= 90) return 'cautious';
  return 'associate';
}
const PERMISSION_TEXT = { cite: '可引用', cautious: '需谨慎', associate: '仅联想' };

// 分段衰减：3 天内新鲜度说话，3 天后重要度/情绪权重说话
function segmentedScore(rank, m, dualChannel) {
  const ageDays = Math.max(0, (Date.now() - Number(m.ts || Date.now())) / 86400000);
  const fresh = Math.exp(-ageDays * (MEM_PARAMS.recallDecayWeight / 4));
  const impt = 0.5 + Number(m.importance || 1) * 0.35;
  const depthBonus = 1 + (MAX_DEPTH - Number(m.depth || 0)) * 0.25;
  const hitBonus = 1 + Math.min(5, Number(m.hits || 0)) * 0.08;
  let weight = ageDays <= 3 ? (0.75 * fresh + 0.25 * impt) : (0.3 * fresh + 0.7 * impt);
  if (ageDays > 30) weight *= MEM_PARAMS.oldMemoryBoost;            // 旧事加权
  if (RECALL_MOOD >= 55) weight *= MEM_PARAMS.moodMemoryBoost;      // 心情好，想起愉快的事
  else if (RECALL_MOOD <= 35) weight *= MEM_PARAMS.moodMemorySuppress;
  // PEOPLE_DECAY_V1：按人加权（同一条记忆，跟"在乎的人"有关就淡得慢一点）
  weight *= personFactor(m);
  return -Number(rank) * weight * depthBonus * hitBonus * (dualChannel ? 1.15 : 1);
}


// 叙事合并：同一 scope + subject、事实 ≥3 条的，按时间顺序合成一段话，写进 episodes。
// 不调用任何模型——用事实原句串起来，保证内容不编造，只是把散点变成一段可检索的上下文。
export function buildEpisodes({ minFacts = 3, minInterval = 6 * 3600 * 1000 } = {}) {
  if (!db) return { built: 0 };
  try {
    const row = db.prepare(`SELECT value FROM meta WHERE key = 'last_episode_at'`).get();
    const last = Number(row?.value || 0);
    if (last && Date.now() - last < minInterval) return { built: 0, skipped: true };
  } catch {}
  let built = 0;
  try {
    const groups = db.prepare(`
      SELECT scope, COALESCE(NULLIF(TRIM(subject), ''), '(未标)') AS subj, COUNT(*) AS n
      FROM memories GROUP BY scope, subj HAVING n >= ? ORDER BY n DESC LIMIT 40
    `).all(minFacts);
    for (const g of groups) {
      const facts = db.prepare(`
        SELECT id, ts, content, importance FROM memories
        WHERE scope = ? AND COALESCE(NULLIF(TRIM(subject), ''), '(未标)') = ?
        ORDER BY ts DESC LIMIT 12
      `).all(g.scope, g.subj);
      if (facts.length < minFacts) continue;
      const head = g.subj === '(未标)' ? '' : g.subj + '：';
      let text = head;
      for (const f of facts.sort((a, b) => a.ts - b.ts)) {
        const line = String(f.content).replace(/\s+/g, ' ').trim();
        if (text.length + line.length > 320) break;
        text += line + '；';
      }
      text = text.replace(/；$/, '。');
      if (text.length < 20) continue;
      const ids = facts.map((f) => f.id).join(',');
      const old = db.prepare(`SELECT id FROM episodes WHERE scope = ? AND subject = ?`).get(g.scope, g.subj);
      let eid = 0;
      if (old) {
        db.prepare(`UPDATE episodes SET ts = ?, text = ?, fact_ids = ?, created_at = ? WHERE id = ?`)
          .run(Date.now(), text, ids, Date.now(), old.id);
        eid = old.id;
        try { db.prepare(`DELETE FROM episodes_fts WHERE rowid = ?`).run(eid); } catch {}
      } else {
        const info = db.prepare(`INSERT INTO episodes(ts, scope, subject, text, fact_ids, created_at) VALUES (?,?,?,?,?,?)`)
          .run(Date.now(), g.scope, g.subj, text, ids, Date.now());
        eid = Number(info.lastInsertRowid);
      }
      db.prepare(`INSERT INTO episodes_fts(rowid, tokens) VALUES (?, ?)`).run(eid, tokensOf(text).join(' '));
      built += 1;
    }
    db.prepare(`INSERT INTO meta(key, value) VALUES('last_episode_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(Date.now()));
  } catch (e) {
    return { built, error: String(e?.message ?? e) };
  }
  return { built };
}


// 实体三字段：
//   facts         —— 关于这个星座的稳定事实（取重要度高的若干条，串起来）
//   current_status—— 最近 14 天内的动态（新的几条）
//   judgment      —— 她自己的看法，只能由她写（setEntityJudgment），自动构建永不覆盖
export function buildEntities() {
  if (!db) return { built: 0 };
  let built = 0;
  try {
    const groups = db.prepare(`
      SELECT scope, COALESCE(NULLIF(TRIM(subject), ''), '') AS subj, COUNT(*) AS n
      FROM memories WHERE subj != '' GROUP BY scope, subj
    `).all();
    const now = Date.now();
    const TWO_WEEKS = 14 * 24 * 3600 * 1000;
    for (const g of groups) {
      const facts = db.prepare(`
        SELECT content, ts, importance FROM memories
        WHERE scope = ? AND TRIM(subject) = ?
        ORDER BY importance DESC, hits DESC, ts DESC LIMIT 14
      `).all(g.scope, g.subj);
      if (!facts.length) continue;
      const factsText = facts.map((f) => String(f.content).trim()).filter(Boolean).join('；').slice(0, 600);
      const recent = db.prepare(`
        SELECT content, ts FROM memories
        WHERE scope = ? AND TRIM(subject) = ? AND ts >= ?
        ORDER BY ts DESC LIMIT 5
      `).all(g.scope, g.subj, now - TWO_WEEKS);
      const statusText = recent.length
        ? recent.map((r) => String(r.content).trim()).join('；').slice(0, 400)
        : '';
      const old = db.prepare(`SELECT id FROM entities WHERE scope = ? AND name = ?`).get(g.scope, g.subj);
      if (old) {
        db.prepare(`UPDATE entities SET facts = ?, current_status = ?, fact_count = ?, updated_at = ? WHERE id = ?`)
          .run(factsText, statusText, facts.length, now, old.id);
      } else {
        db.prepare(`INSERT INTO entities(scope, name, facts, current_status, judgment, fact_count, updated_at) VALUES (?,?,?,?,'',?,?)`)
          .run(g.scope, g.subj, factsText, statusText, facts.length, now);
      }
      built += 1;
    }
  } catch (e) {
    return { built, error: String(e?.message ?? e) };
  }
  return { built };
}

// 她自己的判断：只写这一栏，别动事实
export function setEntityJudgment({ scope, name, judgment }) {
  if (!db) return { ok: false, error: '记忆库未加载' };
  const j = String(judgment ?? '').trim();
  if (!j) return { ok: false, error: '判断不能为空' };
  const now = Date.now();
  const old = db.prepare(`SELECT id FROM entities WHERE scope = ? AND name = ?`).get(String(scope), String(name));
  if (!old) {
    db.prepare(`INSERT INTO entities(scope, name, facts, current_status, judgment, fact_count, updated_at) VALUES (?,?,?,'',?,0,?)`)
      .run(String(scope), String(name), '', j, now);
    return { ok: true, created: true };
  }
  db.prepare(`UPDATE entities SET judgment = ?, updated_at = ? WHERE id = ?`).run(j, now, old.id);
  return { ok: true };
}

export function listEntities({ scopes = [] } = {}) {
  if (!db) return [];
  try {
    if (scopes.length) {
      const ph = scopes.map(() => '?').join(',');
      return db.prepare(`SELECT * FROM entities WHERE scope IN (${ph}) ORDER BY fact_count DESC`).all(...scopes);
    }
    return db.prepare(`SELECT * FROM entities ORDER BY fact_count DESC`).all();
  } catch { return []; }
}

export function getEntity({ scope, name }) {
  if (!db) return null;
  try {
    return db.prepare(`SELECT * FROM entities WHERE scope = ? AND name = ?`).get(String(scope), String(name)) || null;
  } catch { return null; }
}

/**
 * EMBED_V1：给还没算过/内容变过的记忆补向量。
 * 逐条算、算一条存一条 —— 中途失败也不会丢进度。
 * @returns {{嵌入式:number, 失败:number, 剩余:number}}
 */
export async function embedMissingMemories({ limit = 200 } = {}) {
  if (!db) return { embedded: 0, failed: 0, remaining: 0 };
  const rows = db.prepare(`
    SELECT m.id, m.content FROM memories m
    LEFT JOIN memory_vectors v ON v.memory_id = m.id
    WHERE v.memory_id IS NULL
    LIMIT ?
  `).all(limit);
  let ok = 0, bad = 0;
  for (const r of rows) {
    const vec = await embEmbed(r.content);
    if (!vec) { bad += 1; continue; }
    const h = String(r.content).slice(0, 200);
    try {
      db.prepare(`
        INSERT INTO memory_vectors (memory_id, model, dim, vec, content_hash, updated_at)
        VALUES (?, 'bge-m3', ?, ?, ?, ?)
        ON CONFLICT(memory_id) DO UPDATE SET vec=excluded.vec, content_hash=excluded.content_hash, updated_at=excluded.updated_at
      `).run(r.id, vec.length, embToBlob(vec), h, Date.now());
      ok += 1;
    } catch { bad += 1; }
  }
  const left = db.prepare('SELECT COUNT(*) AS n FROM memories m LEFT JOIN memory_vectors v ON v.memory_id = m.id WHERE v.memory_id IS NULL').get();
  return { embedded: ok, failed: bad, remaining: Number(left?.n ?? 0) };
}

// OPTIMIZE_1124：新记忆自动补向量。以前只在 11-23 手动跑过一次，之后记的都没有向量、语义召回找不到。
// 启动 1 分钟后补一次，之后每 10 分钟一次，每次最多 60 条；Ollama 没开就整批失败、下次再来，不影响聊天。
let backfillTimer = null;
let backfillBusy = false;
export function startEmbedBackfill({ everyMs = 10 * 60 * 1000, batch = 60, log = () => {} } = {}) {
  if (backfillTimer) return;
  const tick = async () => {
    if (!db || backfillBusy) return;
    backfillBusy = true;
    try {
      const r = await embedMissingMemories({ limit: batch });
      if (r.embedded) log(`记忆星图补算向量 ${r.embedded} 条（失败 ${r.failed}，剩 ${r.remaining}）`);
    } catch {} finally { backfillBusy = false; }
  };
  setTimeout(tick, 60 * 1000).unref?.();
  backfillTimer = setInterval(tick, everyMs);
  backfillTimer.unref?.();
}

// OPTIMIZE_1124：向量常驻内存，不再每条消息把两千多条 blob 从库里重新解码。
// 缓存按 memory_vectors 行数判脏：补算/新增后行数变了就整表重载一次。
let vecCache = null; // { n, rows: [{ id, scope, vec }] }
function loadVecCache() {
  const cnt = Number(db.prepare('SELECT COUNT(*) AS n FROM memory_vectors').get()?.n ?? 0);
  if (vecCache && vecCache.n === cnt) return vecCache.rows;
  const rows = [];
  for (const r of db.prepare(`
    SELECT v.memory_id AS id, m.scope AS scope, v.vec AS vec FROM memory_vectors v
    JOIN memories m ON m.id = v.memory_id
  `).all()) {
    const vec = embFromBlob(r.vec);
    if (vec) rows.push({ id: Number(r.id), scope: r.scope, vec });
  }
  vecCache = { n: cnt, rows };
  return rows;
}

/** EMBED_V1：按语义找记忆（与字面召回互补）。失败时返回空数组，绝不抛。 */
export async function semanticMemoryIds({ query, scopes = ['owner'], limit = 20, touch = true } = {}) {
  if (!db) return [];
  try {
    const qv = await embEmbed(query);
    if (!qv) return [];
    const allow = new Set(scopes.length ? scopes : ['owner']);
    const scored = [];
    for (const r of loadVecCache()) {
      if (!allow.has(r.scope)) continue;
      const sim = embCosine(qv, r.vec);
      if (sim > 0.35) scored.push({ id: r.id, sim });
    }
    scored.sort((a, b) => b.sim - a.sim);
    const top = scored.slice(0, limit);
    // OPTIMIZE_1124：语义想起来的也算复习一次（以前只有字面召回才 +1，导致九成多记忆从没命中过）
    if (touch) for (const t of top) touchMemory(t.id);
    return top;
  } catch {
    return [];
  }
}

/** EMBED_V1：按 id 取正文（语义召回命中后取原文给模型看）。 */
export function memorySnippets(ids = []) {
  if (!db || !Array.isArray(ids) || ids.length === 0) return [];
  try {
    const ph = ids.map(() => '?').join(',');
    const rows = db.prepare(`SELECT id, scope, subject, content FROM memories WHERE id IN (${ph})`).all(...ids.map(Number));
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    return ids.map((id) => byId.get(Number(id))).filter(Boolean);
  } catch {
    return [];
  }
}

export function embedStats() {
  if (!db) return { total: 0, embedded: 0, model: 'bge-m3' };
  try {
    const t = db.prepare('SELECT COUNT(*) AS n FROM memories').get();
    const e = db.prepare('SELECT COUNT(*) AS n FROM memory_vectors').get();
    return { total: Number(t?.n ?? 0), embedded: Number(e?.n ?? 0), model: 'bge-m3' };
  } catch {
    return { total: 0, embedded: 0, model: 'bge-m3' };
  }
}

export function recall({ query, scopes = ['owner'], memoryLimit = 6, episodeLimit = 3 }) {
  if (!db) return { memories: [], episodes: [], narratives: [] };
  const q = ftsQuery(query);
  if (!q) return { memories: [], episodes: [] };
  const scopeList = scopes.length ? scopes : ['owner'];
  const ph = scopeList.map(() => '?').join(',');

  let memories = [];
  try {
    const rows = db.prepare(`
      SELECT m.id, m.ts, m.scope, m.subject, m.content, m.importance, m.hits, m.depth, bm25(memories_fts) AS rank
      FROM memories_fts JOIN memories m ON m.id = memories_fts.rowid
      WHERE memories_fts MATCH ? AND m.scope IN (${ph})
      ORDER BY rank LIMIT 40
    `).all(q, ...scopeList);
    memories = rows
      .map((r) => ({
        ...r,
        score: segmentedScore(r.rank, r, false)
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, memoryLimit);
    for (const m of memories) touchMemory(m.id);
  } catch {}

  let episodes = [];
  try {
    const rows = db.prepare(`
      SELECT m.id, m.ts, m.scope, m.text, bm25(messages_fts) AS rank
      FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
      WHERE messages_fts MATCH ? AND m.scope IN (${ph}) AND length(m.text) >= 6
      ORDER BY rank LIMIT 30
    `).all(q, ...scopeList);
    const seen = new Set();
    episodes = rows
      .map((r) => ({ ...r, score: -Number(r.rank) * recencyWeight(r.ts) }))
      .sort((a, b) => b.score - a.score)
      .filter((r) => {
        const k = r.text.slice(0, 12);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, episodeLimit);
  } catch {}

  // 双通道：某个事实的关键片段也出现在命中的原话里，就认为两条通道都命中了
  const episodeText = episodes.map((e) => String(e.text || '')).join(' ');
  for (const m of memories) {
    const key = String(m.content || '').slice(0, 6);
    const dual = key.length >= 4 && episodeText.includes(key);
    m.permission = recallPermission(m, dual);
  }
  let narratives = [];
  try {
    const rows = db.prepare(`
      SELECT e.id, e.ts, e.scope, e.subject, e.text, bm25(episodes_fts) AS rank
      FROM episodes_fts JOIN episodes e ON e.id = episodes_fts.rowid
      WHERE episodes_fts MATCH ? AND e.scope IN (${ph})
      ORDER BY rank LIMIT 10
    `).all(q, ...scopeList);
    narratives = rows
      .map((r) => ({ ...r, score: -Number(r.rank) * 1.5 * recencyWeight(r.ts) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);
  } catch {}

  if (!memories.length && !episodes.length) {
    try {
      const rows = db.prepare(`
        SELECT id, ts, scope, content, importance, hits, depth FROM memories
        WHERE scope IN (${ph}) ORDER BY depth ASC, hits DESC, importance DESC, ts DESC LIMIT 2
      `).all(...scopeList);
      memories = rows.map((r) => ({ ...r, score: 0 }));
    } catch {}
  }
  return { memories, episodes, narratives };
}

// 常驻注入：depth 最浅、热度最高的那几条，保证「最亮的那几颗星」永远在场。
// TIME_SENSE_EVENTS_V1：按时间倒序取最近几条记忆，供「事件时间感」注入（带 ts）。
export function recentMemories({ scopes = ['owner'], limit = 3 } = {}) {
  if (!db) return [];
  const scopeList = scopes.length ? scopes : ['owner'];
  const ph = scopeList.map(() => '?').join(',');
  try {
    return db.prepare(`
      SELECT id, ts, scope, subject, content, importance FROM memories
      WHERE scope IN (${ph}) AND ts > 0
      ORDER BY ts DESC LIMIT ?
    `).all(...scopeList, limit);
  } catch { return []; }
}

export function topMemories({ scopes = ['owner'], limit = 2 } = {}) {
  if (!db) return [];
  const scopeList = scopes.length ? scopes : ['owner'];
  const ph = scopeList.map(() => '?').join(',');
  try {
    return db.prepare(`
      SELECT id, ts, scope, subject, content, importance, hits, depth FROM memories
      WHERE scope IN (${ph}) AND depth = 0
      ORDER BY hits DESC, importance DESC, ts DESC LIMIT ?
    `).all(...scopeList, limit);
  } catch { return []; }
}

// 每周下沉：所有记忆 depth+1（封顶 3），hits 按 0.7 衰减，避免老条目永远霸占顶层。
export function sinkMemories({ force = false } = {}) {
  if (!db) return { sunk: 0, skipped: true };
  try {
    const row = db.prepare(`SELECT value FROM meta WHERE key = 'last_sink_at'`).get();
    const last = Number(row?.value || 0);
    if (!force && last && Date.now() - last < WEEK) return { sunk: 0, skipped: true };
  } catch {}
  let sunk = 0;
  try {
    const rows = db.prepare(`SELECT id, depth, hits FROM memories`).all();
    const stmt = db.prepare(`UPDATE memories SET depth = ?, hits = ?, last_sink_at = ? WHERE id = ?`);
    const now = Date.now();
    for (const r of rows) {
      stmt.run(Math.min(MAX_DEPTH, Number(r.depth || 0) + 1), Math.floor(Number(r.hits || 0) * 0.7), now, r.id);
      sunk += 1;
    }
    db.prepare(`INSERT INTO meta(key, value) VALUES('last_sink_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(now));
  } catch {}
  return { sunk, skipped: false };
}

export function recallLine({ query, scopes, memoryLimit = 6, episodeLimit = 3 }) {
  const pinned = topMemories({ scopes, limit: 2 });
  const { memories, episodes, narratives = [] } = recall({ query, scopes, memoryLimit, episodeLimit });
  const pinnedIds = new Set(pinned.map((p) => p.id));
  const rest = memories.filter((m) => !pinnedIds.has(m.id));
  if (!pinned.length && !rest.length && !episodes.length) return '';
  const parts = [];
  if (pinned.length) parts.push(`【最亮的记忆】\n${pinned.map((m) => `- ${m.content}`).join('\n')}`);
  if (rest.length) parts.push(`【相关的旧事】\n${rest.map((m) => `- [${PERMISSION_TEXT[m.permission] || '需谨慎'}] ${m.content}`).join('\n')}`);
  if (narratives.length) parts.push(`【想起了那段时间】\n${narratives.map((n) => `- ${String(n.text).slice(0, 220)}`).join('\n')}`);
  if (episodes.length) parts.push(`【想起当时说过的话】\n${episodes.map((e) => `- ${String(e.text).slice(0, 120)}`).join('\n')}`);
  return `【记忆星图·这轮想起来的】（跟你当前这句相关，不是清单，别逐条念）\n${parts.join('\n')}\n\n`;
}

export function listAll({ limit = 500 } = {}) {
  if (!db) return { memories: [], messages: [] };
  const n = Math.max(1, Math.min(2000, Number(limit) || 500));
  let memories = [];
  let messages = [];
  try {
    memories = db.prepare(`
      SELECT id, ts, scope, subject, content, importance, hits, depth, last_hit_at FROM memories
      ORDER BY depth ASC, hits DESC, importance DESC, ts DESC LIMIT ?
    `).all(n);
  } catch {}
  try {
    messages = db.prepare(`
      SELECT id, ts, scope, chat_key, sender_name, text FROM messages ORDER BY ts DESC LIMIT ?
    `).all(n);
  } catch {}
  return { memories, messages };
}

export function starmapStats() {
  if (!db) return { ok: false };
  const one = (sql) => { try { return db.prepare(sql).get(); } catch { return {}; } };
  return {
    ok: true,
    path: dbPath,
    messages: one('SELECT COUNT(*) AS n FROM messages').n ?? 0,
    memories: one('SELECT COUNT(*) AS n FROM memories').n ?? 0,
    depth0: one('SELECT COUNT(*) AS n FROM memories WHERE depth = 0').n ?? 0,
    lastMessageAt: one('SELECT MAX(ts) AS t FROM messages').t ?? 0
  };
}
