/**
 * embed.js — 本地语义向量（Ollama bge-m3）。
 *
 * 为什么需要它（2026-11-23 主人问「还有什么能本地部署」时定的第 2 步）：
 * 星图现在召回靠 FTS5 字面命中（二字切片 + BM25）。换个说法就问不回来了 ——
 * 「他提过海」召不到「想带你去看海」，因为字面不重合。
 *
 * **完全本地**：Ollama 的 bge-m3，127.0.0.1:11434，不吃显存大头（1GB 级内存），
 * 不联网、不花钱、不外传任何聊天内容。
 *
 * 失败时**一律返回 null**，调用方按"没有向量"降级回纯字面召回 ——
 * 记忆检索绝不能因为向量服务挂了而整个失效。
 */

const ENDPOINT = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const MODEL = process.env.OLLAMA_EMBED_MODEL || 'bge-m3';
const DIM = 1024;
const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS || 20000);

/** 文本 → 向量（Float32Array）；失败返回 null。 */
export async function embed(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  try {
    const res = await fetch(`${ENDPOINT}/api/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, prompt: t.slice(0, 2000) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const vec = json?.embedding ?? json?.embeddings?.[0];
    if (!Array.isArray(vec) || vec.length === 0) return null;
    return Float32Array.from(vec);
  } catch {
    return null;
  }
}

/** 批量：并发度 2，避免把本地 Ollama 打满。 */
export async function embedMany(texts, onProgress) {
  const out = [];
  for (let i = 0; i < texts.length; i += 2) {
    const pair = texts.slice(i, i + 2).map((t) => embed(t));
    const got = await Promise.all(pair);
    out.push(...got);
    if (onProgress) onProgress(Math.min(texts.length, i + 2), texts.length);
  }
  return out;
}

export function toBlob(vec) {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function fromBlob(buf) {
  if (!buf) return null;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.byteLength !== DIM * 4) return null;
  const copy = new Float32Array(DIM);
  Buffer.from(copy.buffer).set(b);
  return copy;
}

/** 余弦相似度（两个已归一化或未归一化都行）。 */
export function cosine(a, b) {
  if (!a || !b) return 0;
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

export const EMBED_META = { endpoint: ENDPOINT, model: MODEL, dim: DIM };
export default { embed, embedMany, toBlob, fromBlob, cosine, EMBED_META };
