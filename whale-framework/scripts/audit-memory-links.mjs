import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const directory = process.argv[2];
if (!directory) throw new Error('需要已完成的快照目录');
const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
if (manifest.status !== 'complete' || fs.existsSync(path.join(directory, 'INCOMPLETE'))) throw new Error('快照未完成');
const meow = new DatabaseSync(path.join(directory, 'memory/meow.db'), { readOnly: true });
const star = new DatabaseSync(path.join(directory, 'memory/starmap.db'), { readOnly: true });
try {
  const levels = ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules'];
  const contentStates = new Map();
  const counts = {};
  for (const level of levels) {
    counts[level] = meow.prepare(`SELECT status, count(*) n FROM ${level} GROUP BY status`).all();
    for (const row of meow.prepare(`SELECT content,status FROM ${level}`).all()) {
      const key = row.content?.trim();
      if (!key) continue;
      if (!contentStates.has(key)) contentStates.set(key, new Set());
      contentStates.get(key).add(row.status);
    }
  }
  const ftsColumns = star.prepare('PRAGMA table_info(memories_fts)').all().map(r => r.name);
  const facts = star.prepare('SELECT content FROM memories').all();
  let archivedOnlyMatches = 0, activeMatches = 0;
  for (const row of facts) {
    const states = contentStates.get(row.content?.trim());
    if (states?.has('active')) activeMatches++;
    else if (states?.has('archived')) archivedOnlyMatches++;
  }
  console.log(JSON.stringify({ snapshotStartedAt: manifest.startedAt, counts,
    starFacts: facts.length, ftsColumns,
    factsMissingFromFts: star.prepare('SELECT count(*) n FROM memories m LEFT JOIN memories_fts f ON m.id=f.rowid WHERE f.rowid IS NULL').get().n,
    orphanFtsRows: star.prepare('SELECT count(*) n FROM memories_fts f LEFT JOIN memories m ON m.id=f.rowid WHERE m.id IS NULL').get().n,
    factRowsMatchingActiveMeowContent: activeMatches,
    factRowsMatchingArchivedMeowContentWithoutActiveVersion: archivedOnlyMatches,
    note: '仅按完全相同正文作只读对照，不能据此自动删除或改变来源归属。'
  }, null, 2));
} finally { meow.close(); star.close(); }
