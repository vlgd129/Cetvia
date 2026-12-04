import { MemoryReader } from '../src/memory-reader.mjs';
const [directory, query = '主人 约定'] = process.argv.slice(2);
if (!directory) throw new Error('用法：node scripts/preview-memory.mjs 快照目录 查询词');
const reader = new MemoryReader({ directory, audience: 'owner' });
try {
  const hits = reader.search(query);
  // The CLI intentionally prints only diagnostics; private text stays local in the reader.
  console.log(JSON.stringify({ persona: { name: reader.identity.name, chars: reader.identity.persona.length,
    notebookChars: reader.identity.notebook.length, truncated: false }, stats: reader.stats,
    hits: hits.map(({ sources, evidence, content }) => ({ sources, evidence, chars: content.length })),
    status: '离线私人预览；未调用模型、未发送 QQ 消息' }, null, 2));
} finally { reader.close(); }
