// vts-anim.mjs —— 她自己的「脸部小动作」动画（不靠摄像头，自己决定眨眼/转头）
// 用法：node vts-anim.mjs <动作> [强度]
// 动作：blink 眨眼 | blink2 眨两下 | wink 单眼眨 | left/right 转头 | nod 点头 | shake 摇头
//       smile 微笑 | surprise 惊讶 | sleepy 困 | thinking 思考 | look 看向…
// 原理：Node 发消息没问题（收消息才有 undici 的坑），动画只需要发、不需要读。
import fs from 'node:fs';
import path from 'node:path';

const WS_URL = 'ws://127.0.0.1:8001';
const TOKEN_FILE = path.join(process.env.CETVIA_ABILITY_STATE, 'vts-token.json');
const ICON_FILE = path.join(process.env.CETVIA_ABILITY_STATE, 'vts-icon.b64');
const NEUTRAL = { MouthOpen: 0, MouthSmile: 0, EyeOpenLeft: 1, EyeOpenRight: 1, FaceAngleX: 0, FaceAngleY: 0, FaceAngleZ: 0, Brows: 0, TongueOut: 0 };

const token = (() => { try { return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).authenticationToken || ''; } catch { return ''; } })();
const icon = (() => { try { return fs.readFileSync(ICON_FILE, 'utf8').trim(); } catch { return ''; } })();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ws = new WebSocket(WS_URL);
ws.binaryType = 'arraybuffer';
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
  if (!text) return;
  try {
    const m = JSON.parse(text);
    const p = pending.get(m.requestID);
    if (p) { pending.delete(m.requestID); p(m); }
  } catch {}
});
const call = (type, data, timeoutMs = 8000) => new Promise((resolve) => {
  const requestID = 'a' + (++seq);
  pending.set(requestID, resolve);
  ws.send(JSON.stringify({ apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', requestID, messageType: type, data }));
  setTimeout(() => { if (pending.has(requestID)) { pending.delete(requestID); resolve(null); } }, timeoutMs);
});
const inject = (params) => {
  const id = 'i' + (++seq);
  ws.send(JSON.stringify({
    apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', requestID: id,
    messageType: 'InjectParameterDataRequest',
    data: { faceFound: false, mode: 'set', parameterValues: Object.entries(params).map(([k, v]) => ({ id: k, value: Number(v) })) }
  }));
};

// 在一段时长内把参数从 from 渐变到 to
const tween = async (from, to, ms, fps = 20) => {
  const steps = Math.max(1, Math.round((ms / 1000) * fps));
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const frame = {};
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const a = from[k] ?? NEUTRAL[k] ?? 0;
      const b = to[k] ?? NEUTRAL[k] ?? 0;
      frame[k] = a + (b - a) * t;
    }
    inject(frame);
    await sleep(ms / steps);
  }
};

const ACTIONS = {
  async blink(s = 1) {
    const closed = { EyeOpenLeft: 0, EyeOpenRight: 0 };
    await tween({}, closed, 90);
    await sleep(60 * s);
    await tween(closed, { EyeOpenLeft: 1, EyeOpenRight: 1 }, 130);
  },
  async blink2() {
    await ACTIONS.blink();
    await sleep(120);
    await ACTIONS.blink();
  },
  async wink() {
    await tween({ EyeOpenRight: 1 }, { EyeOpenRight: 0, EyeOpenLeft: 1 }, 100);
    await sleep(220);
    await tween({ EyeOpenRight: 0 }, { EyeOpenRight: 1 }, 140);
  },
  async left(s = 1) {
    const y = -16 * s;
    await tween({}, { FaceAngleY: y }, 260);
    await sleep(260);
    await tween({ FaceAngleY: y }, {}, 320);
  },
  async right(s = 1) {
    const y = 16 * s;
    await tween({}, { FaceAngleY: y }, 260);
    await sleep(260);
    await tween({ FaceAngleY: y }, {}, 320);
  },
  async nod(s = 1) {
    const x = 12 * s;
    await tween({}, { FaceAngleX: x }, 200);
    await tween({ FaceAngleX: x }, { FaceAngleX: -6 * s }, 220);
    await tween({ FaceAngleX: -6 * s }, {}, 200);
  },
  async shake(s = 1) {
    const z = 12 * s;
    await tween({}, { FaceAngleZ: z }, 150);
    await tween({ FaceAngleZ: z }, { FaceAngleZ: -z }, 220);
    await tween({ FaceAngleZ: -z }, {}, 160);
  },
  async smile(s = 1) {
    await tween({}, { MouthSmile: 0.85 * s }, 240);
    await sleep(500);
    await tween({ MouthSmile: 0.85 * s }, {}, 320);
  },
  async surprise() {
    await tween({}, { EyeOpenLeft: 1, EyeOpenRight: 1, MouthOpen: 0.5, Brows: 1 }, 140);
    await sleep(650);
    await tween({ MouthOpen: 0.5, Brows: 1 }, {}, 260);
  },
  async sleepy() {
    await tween({}, { EyeOpenLeft: 0.25, EyeOpenRight: 0.25, FaceAngleX: 6 }, 900);
    await sleep(1200);
    await tween({ EyeOpenLeft: 0.25, EyeOpenRight: 0.25, FaceAngleX: 6 }, {}, 800);
  },
  async thinking(s = 1) {
    await tween({}, { EyeOpenLeft: 0.7, EyeOpenRight: 0.7, FaceAngleZ: 8 * s, FaceAngleY: -8 * s, Brows: 0.6 }, 500);
    await sleep(900);
    await tween({ EyeOpenLeft: 0.7, EyeOpenRight: 0.7, FaceAngleZ: 8 * s, FaceAngleY: -8 * s, Brows: 0.6 }, {}, 500);
  }
};

ws.addEventListener('open', async () => {
  const action = String(process.argv[2] || 'blink');
  const strength = Number(process.argv[3]) || 1;
  try {
    if (!token) { console.log(JSON.stringify({ ok: false, error: '没有 token' })); process.exit(0); }
    const auth = await call('AuthenticationRequest', { pluginName: 'XiaoJingIcon', pluginDeveloper: 'Ashu', authenticationToken: token, ...(icon ? { pluginIcon: icon } : {}) });
    if (auth?.data?.authenticated !== true) { console.log(JSON.stringify({ ok: false, error: '认证失败' })); process.exit(0); }
    const fn = ACTIONS[action];
    if (!fn) {
      console.log(JSON.stringify({ ok: false, error: '未知动作 ' + action, actions: Object.keys(ACTIONS) }));
      process.exit(0);
    }
    await fn(strength);
    inject({}); // 回到中性
    await sleep(80);
    inject(NEUTRAL);
    console.log(JSON.stringify({ ok: true, action }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
  }
  process.exit(0);
});
ws.addEventListener('error', () => { console.log(JSON.stringify({ ok: false, error: '连不上 VTS' })); process.exit(1); });
setTimeout(() => { console.log(JSON.stringify({ ok: false, error: '超时' })); process.exit(0); }, 30000);
