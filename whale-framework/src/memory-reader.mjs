// Independent, offline, owner-only rehearsal. No SnowLuma/DSH modules are loaded.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const LEVELS = ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules'];
function terms(text) {
  const result = new Set();
  for (const match of String(text).toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z0-9_]{2,}/gu)) {
    const word = match[0];
    if (/^[a-z0-9_]+$/.test(word) || word.length === 1) result.add(word);
    else for (let i = 0; i < word.length - 1; i++) result.add(word.slice(i, i + 2));
  }
  return [...result];
}
function manifestFile(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.status !== 'complete' || fs.existsSync(path.join(directory, 'INCOMPLETE'))) throw new Error('快照未完成');
  const paths = new Map();
  for (const asset of manifest.assets) {
    if (!asset.name || asset.name.includes('\\') || path.isAbsolute(asset.name) || asset.name.split('/').some(s => !s || s === '.' || s === '..')) throw new Error('快照路径无效');
    const absolute = path.join(directory, ...asset.name.split('/'));
    const data = fs.readFileSync(absolute);
    if (crypto.createHash('sha256').update(data).digest('hex') !== asset.sha256) throw new Error('快照内容与清单不符');
    if (paths.has(asset.name)) throw new Error('快照资产重复');
    paths.set(asset.name, absolute);
  }
  const roleName = manifest.configuration?.activeRole;
  if (!roleName || /[\\/]/.test(roleName) || !paths.has(`personas/${roleName}.md`)) throw new Error('缺少当前人格，拒绝用默认人格替代');
  for (const required of ['memory/notebook.md', 'memory/meow.db', 'memory/starmap.db']) {
    if (!paths.has(required)) throw new Error('快照缺少必需资产：' + required);
  }
  return { manifest, paths, roleName };
}

export class MemoryReader {
  #index;
  #entries;
  constructor({ directory, audience }) {
    if (audience !== 'owner') throw new Error('该原型仅支持主人的私人预览，不可用于群聊或朋友会话');
    const { paths, roleName } = manifestFile(directory);
    this.identity = Object.freeze({ name: roleName,
      persona: fs.readFileSync(paths.get(`personas/${roleName}.md`), 'utf8'),
      notebook: fs.readFileSync(paths.get('memory/notebook.md'), 'utf8') });
    const meow = new DatabaseSync(paths.get('memory/meow.db'), { readOnly: true });
    let star;
    const merged = new Map(), blocked = new Set();
    let sourceRows = 0, skippedArchivedCopies = 0, skippedOtherScopes = 0;
    try {
      star = new DatabaseSync(paths.get('memory/starmap.db'), { readOnly: true });
      const add = (content, source, importance, evidence) => {
        const key = String(content || '').trim();
        if (!key) return;
        if (!merged.has(key)) merged.set(key, { content: key, sources: [], importance: 0, evidence });
        const item = merged.get(key);
        item.sources.push(source);
        item.importance = Math.max(item.importance, Number(importance) || 1);
        if (evidence === 'active-memory') item.evidence = evidence;
      };
      for (const table of LEVELS) {
        for (const row of meow.prepare(`SELECT id,content,status,importance FROM ${table}`).all()) {
          sourceRows++;
          if (row.status === 'active') add(row.content, `meow:${table}:${row.id}`, row.importance, 'active-memory');
          else blocked.add(String(row.content || '').trim());
        }
      }
      for (const row of star.prepare('SELECT id,scope,content,importance FROM memories').all()) {
        sourceRows++;
        if (!['owner', 'self'].includes(row.scope)) { skippedOtherScopes++; continue; }
        const key = String(row.content || '').trim();
        if (blocked.has(key) && !merged.has(key)) { skippedArchivedCopies++; continue; }
        add(row.content, `starmap:memories:${row.id}`, row.importance, 'legacy-evidence-needs-review');
      }
    } finally { meow.close(); star?.close(); }
    this.#entries = [...merged.values()];
    this.#index = new DatabaseSync(':memory:');
    try {
      this.#index.exec("CREATE VIRTUAL TABLE recall_fts USING fts5(tokens, tokenize='unicode61'); BEGIN");
      const insert = this.#index.prepare('INSERT INTO recall_fts(rowid,tokens) VALUES(?,?)');
      this.#entries.forEach((entry, i) => insert.run(i + 1, terms(entry.content).join(' ')));
      this.#index.exec('COMMIT');
      this.stats = Object.freeze({ sourceRows, indexedMemories: this.#entries.length,
        skippedArchivedCopies, skippedOtherScopes,
        missingIndexRows: this.#entries.length - this.#index.prepare('SELECT count(*) n FROM recall_fts').get().n });
    } catch (e) { this.#index.close(); throw e; }
  }
  search(query, limit = 6) {
    if (typeof query !== 'string' || query.length > 2000) throw new Error('查询须为不超过 2000 字符的文本');
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('结果条数须为 1~20');
    const tokens = terms(query).slice(0, 40);
    if (!tokens.length) return [];
    const match = tokens.map(token => '"' + token.replaceAll('"', '""') + '"').join(' OR ');
    return this.#index.prepare('SELECT rowid,bm25(recall_fts) rank FROM recall_fts WHERE recall_fts MATCH ? ORDER BY rank,rowid LIMIT ?').all(match, limit).map(row => {
      const entry = this.#entries[Number(row.rowid) - 1];
      return { ...entry, sources: [...entry.sources], rank: row.rank };
    });
  }
  close() { this.#index.close(); }
}
