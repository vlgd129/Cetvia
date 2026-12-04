// gemini-see.mjs —— 调 apinebula 中转的 Gemini，多模态（图片 + 音频）
// 用法：node --use-env-proxy gemini-see.mjs '<json>'
//   json: { prompt, images:[path], audio:path, model, max_tokens }
// 输出：{ ok:true, text } 或 { ok:false, error }
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const KEY_FILE = path.join(process.env.CETVIA_ABILITY_STATE, 'gemini-key');
// GEMINI_88API_V1（2026-11-23 23:45 主人给了新的 Gemini key，走 88api）：
// 实测 88api 的 gemini 会先吐 reasoning_content，max_tokens 给小了 content 就是空的——默认给 2000。
const BASE = 'https://api.88api.ai/v1';
// VISION_MODEL_V1（2026-11-24 实测）：gemini-3.8-flash **看不见图**——它在拿到图片 token 后
// 依然回答「画面里没有人」，纯靠语气编；gemini-4-neon 才是真的能看（同一张图能说出金冠、古风长袍、
// 灯笼烟花、紫莲）。所以默认模型改成 neon，3.8-flash 只留作文字兜底。
const DEFAULT_MODEL = 'gemini-4-neon';
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
// GEMINI_CACHE_V1（2026-11-17，主人要「image 也要」）：同图同音频同问题 24 小时内直接复用结果，
// 省掉重复的视觉/音频调用（一张图一次调用约 1~3k tokens）。
const CACHE_FILE = path.join(process.env.CETVIA_ABILITY_STATE, 'gemini-cache.json');
const CACHE_TTL_MS = 24 * 3600 * 1000;
const CACHE_MAX = 300;
function sigOf(prompt, images, audio) {
  const h = crypto.createHash('sha256');
  h.update(prompt + '\u0000' + (audio || '') + '\u0000');
  for (const p of images || []) {
    try { const st = fs.statSync(p); h.update(p + ':' + st.size + ':' + Math.floor(st.mtimeMs)); } catch { h.update(p); }
  }
  return h.digest('hex').slice(0, 32);
}
function readCache() {
  try { const j = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function writeCache(cache) {
  try {
    const now = Date.now();
    const keys = Object.keys(cache).filter((k) => now - Number(cache[k].at || 0) < CACHE_TTL_MS);
    if (keys.length > CACHE_MAX) keys.sort((a, b) => (cache[a].at || 0) - (cache[b].at || 0)).splice(0, keys.length - CACHE_MAX);
    const out = {};
    for (const k of keys) out[k] = cache[k];
    fs.writeFileSync(CACHE_FILE, JSON.stringify(out), 'utf8');
  } catch {}
}

const mimeOf = (p) => {
  const s = String(p).toLowerCase();
  if (s.endsWith('.png')) return 'image/png';
  if (s.endsWith('.webp')) return 'image/webp';
  if (s.endsWith('.gif')) return 'image/gif';
  if (s.endsWith('.mp3')) return 'audio/mpeg';
  if (s.endsWith('.wav')) return 'audio/wav';
  if (s.endsWith('.m4a')) return 'audio/mp4';
  if (s.endsWith('.ogg')) return 'audio/ogg';
  return 'image/jpeg';
};

const main = async () => {
  // 支持两种传参：位置参数 JSON，或 --args-file <path>（PowerShell 传参易被吃掉引号）
  let args = {};
  const argv = process.argv.slice(2);
  const fileIdx = argv.indexOf('--args-file');
  try {
    if (fileIdx >= 0 && argv[fileIdx + 1]) args = JSON.parse(fs.readFileSync(argv[fileIdx + 1], 'utf8'));
    else args = JSON.parse(argv[0] || '{}');
  } catch { args = {}; }
  const prompt = String(args.prompt || '').slice(0, 4000);
  if (!prompt) { console.log(JSON.stringify({ ok: false, error: 'prompt 不能为空' })); return; }
  let key = '';
  try { key = fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch {}
  // KEY_REMOVED_V1（2026-11-23 23:30 主人删掉了 Gemini/GPT 的 API，让我也删）：
  // 没有 key 时给一句人话，别让上游工具拿到一串技术报错。
  if (!key) {
    console.log(JSON.stringify({ ok: false, error: '看图通道已停用：主人 2026-11-23 把 Gemini / GPT 的 API 删了，这台机器上不再保留相关密钥。要恢复就配新的 key。' }));
    return;
  }

  const content = [{ type: 'text', text: prompt }];
  // 图片
  for (const p of (Array.isArray(args.images) ? args.images : []).slice(0, 6)) {
    try {
      const buf = fs.readFileSync(p);
      if (buf.length > MAX_IMAGE_BYTES) { content.push({ type: 'text', text: `（${p} 太大，跳过）` }); continue; }
      content.push({ type: 'image_url', image_url: { url: `data:${mimeOf(p)};base64,${buf.toString('base64')}` } });
    } catch { content.push({ type: 'text', text: `（读不到图片 ${p}）` }); }
  }
  // VIDEO_INPUT_V1（2026-11-20 主人要求「用 gemini 看完整视频」）：
  // 实测中转的 OpenAI 兼容端点用 image_url + data:video/mp4 能直接吃视频，
  // Gemini 会把它当视频读（3 秒 41KB 的测试片花了 5.5k prompt tokens）。
  if (args.video) {
    try {
      const buf = fs.readFileSync(args.video);
      const MB = buf.length / (1024 * 1024);
      if (MB > 18) {
        console.log(JSON.stringify({ ok: false, error: '视频太大（' + MB.toFixed(1) + 'MB），先压到 18MB 以内' }));
        return;
      }
      content.push({ type: 'image_url', image_url: { url: 'data:video/mp4;base64,' + buf.toString('base64') } });
    } catch { content.push({ type: 'text', text: '（读不到视频 ' + args.video + '）' }); }
  }

  // 音频
  if (args.audio) {
    try {
      const buf = fs.readFileSync(args.audio);
      if (buf.length > MAX_AUDIO_BYTES) {
        console.log(JSON.stringify({ ok: false, error: '音频超过 15MB，先用 ffmpeg 截短再试' }));
        return;
      }
      const fmt = mimeOf(args.audio).split('/')[1].replace('mpeg', 'mp3');
      content.push({ type: 'input_audio', input_audio: { data: buf.toString('base64'), format: fmt } });
    } catch { content.push({ type: 'text', text: `（读不到音频 ${args.audio}）` }); }
  }

  // GEMINI_CACHE_V1：命中就直接返回
  const _sig = sigOf(prompt, args.images || [], args.audio || '');
  const _cache = readCache();
  if (_cache[_sig] && Date.now() - Number(_cache[_sig].at || 0) < CACHE_TTL_MS) {
    console.log(JSON.stringify({ ok: true, text: _cache[_sig].text, cached: true }));
    return;
  }

  // MODEL_FALLBACK_V1（2026-11-23 主人开着 VPN 时实测）：
  // gemini 系列上游持续挂（超时 / 503 / SSL EOF），但中转的 gpt-6.2-sol 现在**能看图**。
  // 所以按顺序试：指定模型 → gemini 备选 → gpt 视觉兜底。哪个成了用哪个，并在结果里标 model。
  const primary = String(args.model || DEFAULT_MODEL);
  const order = [...new Set([primary, DEFAULT_MODEL, 'gemini-4-neon', 'gemini-3.8-flash', 'gemini-4-argon'])];
  const tried = [];
  for (const modelName of order) {
    const body = {
      model: modelName,
      messages: [{ role: 'user', content }],
      max_tokens: Math.max(1200, Number(args.max_tokens) || 2000)
    };
    // RETRY_V1（2026-11-20）：中转会偶发 fetch failed，重试两次再放弃
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        const r = await fetch(`${BASE}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(180000)
        });
        const txt = await r.text();
        if (!r.ok) {
          tried.push(`${modelName}:HTTP ${r.status}`);
          break;
        }
        const j = JSON.parse(txt);
        const text = String(j.choices?.[0]?.message?.content ?? '').trim();
        if (!text) { tried.push(`${modelName}:空回复`); break; }
        // GEMINI_CACHE_V1：落缓存（同图同问题 24h 内不再调）
        try { _cache[_sig] = { text, at: Date.now() }; writeCache(_cache); } catch {}
        const usage = j.usage || null;
        console.log(JSON.stringify({ ok: true, text, usage, model: modelName, fallback: modelName !== primary }));
        return;
      } catch (e) {
        if (attempt < 2) { await new Promise((r) => setTimeout(r, 1200 * attempt)); continue; }
        tried.push(`${modelName}:${String(e?.message ?? e).slice(0, 60)}`);
        break;
      }
    }
  }
  console.log(JSON.stringify({ ok: false, error: '所有模型都没成：' + tried.join(' | ') }));
};

await main();
