#!/usr/bin/env node
// BreezeBlue TTS：把一句话合成为音频，放进 QQ 语音库
// 用法：node breeze-tts.mjs --text "..." [--out 名字] [--instructions "..."]
//      node breeze-tts.mjs --text "..." --dry     只估算字数与 credits，不合成
import fs from 'node:fs';
import path from 'node:path';

const ENV = process.env.CETVIA_VOICE_CONFIG;
const LIB = process.env.CETVIA_VOICE_LIBRARY;
const USAGE = path.join(process.env.CETVIA_ABILITY_STATE, 'voice-usage.json');
const API = 'https://api.breezeblue.ai';

const env = Object.fromEntries(
  fs.readFileSync(ENV, 'utf8').split('\n').filter(Boolean).map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const key = env.BREEZE_API_KEY;
const voiceId = env.BREEZE_VOICE_ID || 'voc_u3nxkd5578wc';

const argv = process.argv.slice(2);
const argOf = (n, d = '') => { const i = argv.indexOf('--' + n); return i >= 0 ? (argv[i + 1] ?? d) : d; };
const text = String(argOf('text', '')).trim();
if (!text) { console.error('缺 --text'); process.exit(1); }
if (text.length > 300) { console.error('太长：单条语音不要超过 300 字'); process.exit(1); }
const dry = argv.includes('--dry');

// 计费估算：1 credit = 10 个计费字符，汉字算 2 个
const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
const other = text.length - cjk;
const credits = Math.ceil((cjk * 2 + other) / 10);
const today = new Date().toISOString().slice(0, 10);
const usage = fs.existsSync(USAGE) ? JSON.parse(fs.readFileSync(USAGE, 'utf8')) : {};
usage[today] = usage[today] || { calls: 0, credits: 0 };
const dailyCap = Number(env.BREEZE_DAILY_CREDITS || 400);

if (dry) {
  console.log(JSON.stringify({ ok: true, dry: true, chars: text.length, credits, today: usage[today], cap: dailyCap }, null, 1));
  process.exit(0);
}
if (usage[today].credits + credits > dailyCap) {
  console.log(JSON.stringify({ ok: false, error: `今日语音额度用完（${usage[today].credits}/${dailyCap} credits），明天再说或调高上限` }));
  process.exit(0);
}

const body = { text, model_id: env.BREEZE_MODEL || 'breeze-tts-2', language_code: 'zh' };
const instructions = argOf('instructions', '');
if (instructions) body.instructions = instructions;

let res;
try {
  res = await fetch(`${API}/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: '合成请求失败：' + String(error?.message ?? error) }));
  process.exit(0);
}
const ctype = res.headers.get('content-type') || '';
const buf = Buffer.from(await res.arrayBuffer());
if (!res.ok || !ctype.startsWith('audio')) {
  console.log(JSON.stringify({ ok: false, status: res.status, error: buf.slice(0, 300).toString('utf8').replace(/\s+/g, ' ') }));
  process.exit(0);
}

fs.mkdirSync(LIB, { recursive: true });
const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
const base = String(argOf('out', '') || `语音_${today.replace(/-/g, '')}_${stamp}`).replace(/[\\/:*?"<>|]/g, '_');
const out = path.join(LIB, base + '.mp3');
const raw = out + '.raw.mp3';
fs.writeFileSync(raw, buf);

// TAIL_PAD_V1（2026-11-05 主人反馈「最后两个字听不清/像被截断」）：
// 合成完在尾部补一小段静音（默认 0.45s，可用 --pad 调），让收尾的字有完整时间。
// 失败就用原始音频，绝不因为补静音这一步让整条语音发不出去。
const padSec = Number(argOf('pad', process.env.BREEZE_TAIL_PAD || '0.45')) || 0;
let padded = false;
if (padSec > 0) {
  try {
    const { execFileSync } = await import('node:child_process');
    execFileSync('ffmpeg', ['-y', '-i', raw, '-af', `apad=pad_dur=${padSec}`, '-c:a', 'libmp3lame', '-b:a', '64k', out], { stdio: 'ignore', timeout: 60000 });
    padded = fs.existsSync(out) && fs.statSync(out).size > 0;
  } catch (error) {
    padded = false;
  }
}
if (!padded) fs.copyFileSync(raw, out);
try { fs.unlinkSync(raw); } catch {}

usage[today].calls += 1;
usage[today].credits += credits;
fs.writeFileSync(USAGE, JSON.stringify(usage, null, 2), 'utf8');

const finalBytes = (() => { try { return fs.statSync(out).size; } catch { return buf.length; } })();
console.log(JSON.stringify({ ok: true, file: out, bytes: finalBytes, chars: text.length, credits, tailPadSec: padded ? padSec : 0, todayCredits: usage[today].credits, cap: dailyCap }));
