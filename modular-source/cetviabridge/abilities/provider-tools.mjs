// 安全版 QQ MCP server（stdio）。由 DSH 的 MCP 客户端 spawn。
//
// 安全设计：
// - 只暴露聊天所需的**安全动作子集**（查状态/查群/查消息/发消息），
//   不暴露任何管理类动作（禁言、踢人、改群设置、文件上传下载等）。
// - 发送类工具强制校验白名单：目标群/私聊必须命中 config.json 的
//   allow.groups / allow.private，否则拒绝 —— agent 只能往被允许的地方发消息。
// - 所有调用走 OneBot HTTP API（httpUrl + accessToken）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
// 出站文本的敏感信息拦截**统一由桥接负责**（bridge.js 的 auditAndSend / 各发送端点的
// SENSITIVE_RE 校验）：所有 QQ 发送都经由桥接 HTTP API，因此 MCP 侧不再重复实现一遍。
// 这里 import 只用于「出站审计口径一致」的说明，不在 MCP 内做拦截——
// 在 MCP 里拦会连「安全拒绝理由」都拿不到，反而让模型无法把话说清楚。
import { readCompanionName } from '../companion-profile.mjs';
import { SENSITIVE_RE } from './sensitive.js';
import { serializeModelData } from './qq-model-view.js';
import { createOneBotHttpTransport } from './adapter/onebot-http.js';
import { wrapAbilityHandler } from './module-abilities.mjs';
import toolGroups from './modules-map.json' with { type: 'json' };
import { readDouyinInbox } from './assets/helpers/douyin-inbox.mjs';
import {
  connectDouyinDevTools, createDouyinBackgroundTab, douyinCommentsState, douyinPageIssue, douyinPageLocationGuard, douyinRedirectIssue,
  douyinSearchState, douyinVideoState, douyinVideoUrl, localDouyinDebuggerUrl, readDouyinFeedPage, resolveDouyinVideo, seekDouyinVideo
} from './douyin-read.mjs';

// Several legacy qq_* names refer to desktop chat, memory, or the local media library.
export function requiresQqIntegration(name) {
  if (['chat', 'image', 'music'].includes(toolGroups[name])) return true;
  if (toolGroups[name] === 'sticker') return name !== 'qq_get_self_image';
  return ['qq_status', 'qq_list_friends', 'qq_list_groups', 'qq_get_active_members', 'qq_get_group_members',
    'qq_set_nickname', 'qq_set_wake_config', 'qq_social_state', 'qq_slang_query', 'qq_slang_submit',
    'qq_say', 'qq_send_voice'].includes(name);
}

export function registerProviderTools(server, z, {
  ROOT, local: localDirectory, localOwner, readConfig, auditFile, assets = ROOT, workspace = path.join(ROOT, 'workspace'),
  profile = path.join(ROOT, 'douyin-profile'), voiceConfig, registerAll = false, qqIntegrationEnabled,
  launchVisibleDouyin, searchReceiptFile,
}) {
const qqTools = [];
const stateDirectory = path.join(ROOT, 'state');
const helpers = path.join(assets, 'helpers');
const helperEnv = {
  ...process.env,
  CETVIA_ABILITY_STATE: stateDirectory,
  CETVIA_ABILITY_WORKSPACE: workspace,
  CETVIA_DOUYIN_PROFILE: profile,
  CETVIA_VOICE_CONFIG: voiceConfig ?? path.join(stateDirectory, 'breeze.env'),
  CETVIA_VOICE_LIBRARY: path.join(ROOT, 'audio'),
};

function loadConfig() {
  return readConfig();
}

const cfg = loadConfig();

function getConfig() {
  return loadConfig();
}

function getAccess() {
  const c = getConfig();
  return {
    allowGroups: (c.allow?.groups ?? []).map(String),
    allowPrivate: (c.allow?.private ?? []).map(String),
    denyGroups: (c.deny?.groups ?? []).map(String),
    denyPrivate: (c.deny?.private ?? []).map(String),
    allowAllWhenEmpty: c.allowAllWhenEmpty === true
  };
}

function getOneBotConfig() {
  const c = getConfig();
  return {
    httpUrl: (c.snowluma?.httpUrl ?? 'http://127.0.0.1:3000').replace(/\/+$/, ''),
    token: c.snowluma?.accessToken ?? ''
  };
}

// 与 bridge.allowed 保持一致：allow 列表为空时按 allowAllWhenEmpty 放行
function isAllowed(allowList, denyList, id, allowAllWhenEmpty) {
  const s = String(id);
  if (denyList.includes(s)) return false;
  if (allowList.length > 0) return allowList.includes(s);
  return allowAllWhenEmpty;
}

// 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
function unquoteJsonString(value) {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (t.startsWith('"')) {
    try {
      const parsed = JSON.parse(t);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return value;
}

// 说明：本文件曾经有一对 escapeCqText() / messageSegments()，用于在 MCP 侧构造消息段。
// 它们从来没有被任何工具调用（发送一律走桥接的 /api/send/*，由桥接统一构造文本段并做
// CQ 转义，见 bridge.js 的 onebotSend），属于"看起来在防护、实际是死代码"的假安全。
// 这里直接删除，避免以后有人以为 MCP 侧还有一道 CQ 转义而放松桥接那一层。

const onebotHttp = createOneBotHttpTransport({ getConfig: () => getConfig().snowluma });

async function onebot(action, params = {}) {
  const { httpUrl, token } = getOneBotConfig();
  const res = await onebotHttp.postRaw(action, params, { httpUrl, token, timeoutMs: 15000 });
  if (!res.ok) {
    const hint = res.status === 426 ? '；HTTP 426 通常表示 httpUrl 指向了 WebSocket 端口，请检查 config.json 的 snowluma.httpUrl 是否为 OneBot HTTP API 地址' : '';
    throw new Error(`HTTP ${res.status}${hint}`);
  }
  const body = await res.json();
  if (body.status !== 'ok' || body.retcode !== 0) {
    throw new Error(`OneBot ${action} 失败: retcode=${body.retcode} ${body.wording ?? ''}`);
  }
  return body.data;
}

// 桥接控制台/内部 Agent API 访问：二代仿真模式的状态工具都通过这里读写桥接内存态。
function agentApiBase() {
  const port = Number(getConfig().consolePort) || 3100;
  return `http://127.0.0.1:${port}`;
}
function readConsoleToken() {
  // 每次请求都重新读取，优先 config.json 里的 consoleToken，其次 state/console-token，
  // 避免 token 变化后 MCP 仍使用启动时缓存的旧值导致一直 401。
  //
  // 必须与桥接的校验口径**完全一致**（bridge.js 的 startConsoleServer：长度 16~128、
  // 只允许 [A-Za-z0-9_-]，不合法就忽略并回退 state/console-token）。否则用户手填一个
  // 短令牌时桥接会正常运行，而 MCP 拿着这个桥接根本不认的值去请求 —— 每个工具都 401，
  // 且错误信息里看不出原因是"config.json 里的令牌格式不合法"。
  try {
    const c = getConfig();
    const configured = String(c.consoleToken ?? '').trim();
    if (/^[A-Za-z0-9_-]{16,128}$/.test(configured)) return configured;
  } catch {}
  try {
    const tokenFile = path.join(ROOT, 'state', 'console-token');
    return fs.readFileSync(tokenFile, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * 把桥接返回的 `error` 变成可读文本。
 *
 * 为什么必须有：桥接个别分支会回一个**对象**（例如 `{code, message}`），直接
 * `new Error(obj)` 会把它 String 成 "[object Object]" —— 模型和运维都读不到任何信息。
 * r3 的已知未修项里就记着 `qq_wait_for_messages` 出现过 `error: "\"Error: [object Object]\""`。
 */
function errorText(value, fallback) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    try {
      const text = JSON.stringify(value);
      if (text && text !== '{}') return text.slice(0, 500);
    } catch {}
    const message = value.message ?? value.msg ?? value.error;
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 500);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

async function agentApi(path, init = {}) {
  const timeoutMs = init.timeoutMs || 15000;
  const { timeoutMs: _omit, ...rest } = init;
  const headers = agentHeaders(rest.headers);
  const res = await fetch(`${agentApiBase()}${path}`, { ...rest, headers, signal: AbortSignal.timeout(timeoutMs) });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    throw new Error(errorText(body?.error, `桥接 API HTTP ${res.status}`));
  }
  // 桥接的部分端点会用 200 + {ok:false,error} 表达业务失败（例如发送被审计拦截）。
  // 不检查 body.ok 会把「被拦截」当成「发送成功」上报给模型 —— 模型据此认为消息已发出，
  // 于是不再重试也不告诉用户，是典型的静默错误。
  if (body && typeof body === 'object' && body.ok === false) {
    throw new Error(errorText(body.error, '桥接 API 返回 ok:false（未说明原因）'));
  }
  return body;
}

/**
 * 桥接 API 请求头（含控制台令牌、x-agent-call 与调用方附加头）。
 * 拆出来是为了长轮询通道复用同一套鉴权，避免两条通路口径漂移。
 */
function agentHeaders(extra = {}) {
  const consoleToken = readConsoleToken();
  const headers = {
    'content-type': 'application/json',
    ...(consoleToken ? { 'x-console-token': consoleToken } : {}),
    ...(extra ?? {})
  };
  // 声明「这是一次智能体调用」。桥接据此把「没带会话令牌」判定为**拒绝**，而不是
  // 退化成「管理端全权」——所以这个头绝不能随 token 一起被省略。历史上 331/355/379/877
  // 行用 `...(token ? {headers:{...}} : {})` 把整个头省掉了，于是「模型漏传 token」
  // 不是被拒绝，反而提权成控制台权限（confused deputy）。
  // 令牌本身仍然只在真有时才发：/api/status 的模式探测（legacyReadToolAllowed）本来就是
  // 无令牌调用，桥接对它单独放行并按最小对象返回。
  headers['x-agent-call'] = '1';
  return headers;
}

/**
 * 长轮询专用 POST（`node:http`，不经过 undici）。
 *
 * 为什么必须单独一条：Node 的全局 `fetch` 是 undici，自带 300 秒 `headersTimeout`。
 * 而 `qq_wait_for_messages` 的常规用法就是 `timeoutMs=300000` 的沉睡前观察 ——
 * 客户端会在第 301 秒以 `fetch failed / Headers Timeout Error` 断掉，桥接侧的
 * 长轮询却还在跑满自己的预算：AI 拿不到结果只能重试，而 `activeWaits` 仍占着会话
 * （重新等待被 429），于是空转烧 token（见 issue #24）。`node:http` 没有默认响应超时，
 * 超时完全由这里的计时器按调用方预算控制。
 */
function agentApiLongPoll(path, init = {}) {
  const timeoutMs = Math.max(1000, Number(init.timeoutMs) || 15000);
  const url = new URL(`${agentApiBase()}${path}`);
  const body = init.body == null ? '' : String(init.body);
  const headers = agentHeaders(init.headers);
  headers['content-length'] = Buffer.byteLength(body);
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    let res;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      const error = new Error(`等待超时（${Math.round(timeoutMs / 1000)}s）`);
      finish(error);
      req?.destroy(error);
      res?.destroy();
    }, timeoutMs);
    timer.unref?.();
    try {
      req = http.request({
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        method: init.method || 'GET',
        headers,
        timeout: 0
      }, (response) => {
        res = response;
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          if (settled) return;
          size += chunk.length;
          // 桥接的 wait 响应本来就是小 JSON；超过 4MB 说明对端异常，别把内存吃光。
          if (size > 4 * 1024 * 1024) {
            finish(new Error('等待响应体过大，已中止'));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', (error) => finish(error));
        response.on('aborted', () => finish(new Error('等待响应中断')));
        response.on('close', () => { if (!response.complete) finish(new Error('等待响应中断')); });
        response.on('end', () => {
          if (settled) return;
          let parsed = null;
          try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { parsed = null; }
          const status = response.statusCode || 0;
          if (status < 200 || status >= 300) {
            finish(new Error(errorText(parsed?.error, `桥接 API HTTP ${status}`)));
            return;
          }
          if (parsed && typeof parsed === 'object' && parsed.ok === false) {
            finish(new Error(errorText(parsed.error, '桥接 API 返回 ok:false（未说明原因）')));
            return;
          }
          finish(null, parsed);
        });
      });
      req.on('error', (error) => finish(error));
      req.end(body);
    } catch (error) {
      finish(error);
      req?.destroy();
    }
  });
}

async function authorizeRead(key) {
  // 会话令牌必须显式携带：桥接已把空令牌的请求一律拒绝（避免把该端点变成免鉴权入口）。
  // 旧只读工具没有令牌，因此它们改由 legacyReadToolAllowed() 做模式判定，不再调用本函数。
  throw new Error('旧只读工具没有会话令牌；请使用带会话令牌的 v2 读工具');
}

// 旧只读工具（qq_status 之外的 qq_list_groups / qq_get_group_members / qq_get_group_history）
// 没有会话令牌，因此**只能在封闭 agent（管理员私聊）里使用**。
//
// 这里用「确认是 closed-agent 才放行」的白名单写法，而不是「看到 reserved2 就拒绝」的黑名单写法：
// 桥接的 /api/status 在「带 agent 令牌」时返回的是最小状态对象（不含 mode 字段），
// 用 `status?.mode === 'reserved2'` 判断会得到 undefined ⇒ 黑名单判定为假 ⇒ 旧工具被放行，
// 等于在二代仿真模式下把白名单群名、群成员名单注入模型上下文。
async function legacyReadToolAllowed() {
  const status = await agentApi('/api/status');
  return String(status?.mode ?? '') === 'closed-agent';
}



// ── 工具开关必须在**注册期**生效，而不是只在校验期 ──────────────────────────
//
// 为什么：每个工具的描述 + 参数 schema 都会随 system prompt 在**每一次**请求里重发
// （实测 41 个工具约 8.8k token）。只在校验时 403 的话，被关掉的工具依然占着上下文、
// 依然会让模型看见并调用它（然后拿到一个错误），等于「关了个寂寞」。
//
// 这里用一个注册过滤器统一处理：开关关闭 ⇒ 该工具根本不注册 ⇒ 既省 token 又不给模型误调的机会。
// DSH 在启动时读取工具清单，所以关掉/打开后需要重启 DSH 才会刷新（控制台面板已注明）。
//
// 只列**各模式共用的工具不在其中**：qq_send_group_message / qq_send_private_message / qq_reply
// 同时服务 chat / reserved / closed-agent 模式，用 v2 的开关去决定它们是否注册会误伤其它模式，
// 所以这三个仍然只在调用时由桥接校验。
const TOOL_CONFIG_FLAGS = {
  qq_get_prompt: 'getPrompt',
  qq_get_unread_messages: 'getUnread',
  qq_get_recent_messages: 'getRecent',
  qq_social_state: 'socialState',
  qq_mark_read: 'markRead',
  qq_set_wake_config: 'setWakeConfig',
  qq_send_burst: 'sendBurst',
  qq_send_message: 'sendMessage',
  qq_wait_for_messages: 'waitMessages',
  qq_report_feedback: 'feedback',
  qq_get_my_recent_messages: 'getMyRecent',
  qq_get_message_detail: 'getMessageDetail',
  qq_get_active_members: 'getActiveMembers',
  qq_get_group_members: 'getGroupMembers',
  qq_memory_append: 'memory',
  qq_memory_query: 'memory',
  qq_memory_remove: 'memory',
  qq_memory_clear: 'memory',
  qq_slang_query: 'slangQuery',
  qq_slang_submit: 'slangSubmit',
  qq_send_voice: 'sendVoice',
  qq_list_voices: 'sendVoice',
  // 下面这些曾经漏登记。漏一个不是"多注册一个工具"那么轻：桥接那边按 `v2ToolEnabled(flag)`
  // 在**调用期**一律 403，而这里不登记就等于"控制台显示已关闭、模型每次请求仍收到它的完整
  // 描述与参数 schema，然后调用它、再拿到 403"——既白烧 token（本文件开头 176 行起就是为省这份
  // token 才改注册期过滤的），又诱导模型误调。`qq_set_sticker_remark` 默认就是 `false`
  // （见 bridge.js 的 socialV2.tools 默认表），所以此前它一直是"默认关闭却仍然可见"。
  qq_send_poke: 'sendPoke',
  qq_get_message_images: 'getImages',
  qq_get_forward_msg: 'getForwardMsg',
  qq_list_stickers: 'listStickers',
  qq_get_sticker_image: 'getStickerImage',
  qq_send_sticker: 'sendSticker',
  qq_collect_sticker: 'collectSticker',
  qq_get_self_image: 'getSelfImage',
  qq_sticker_note: 'stickerNote',
  qq_set_sticker_remark: 'setStickerRemark',
};
{
  const registerTool = server.tool.bind(server);
  const moduleGate = {
    readConfig, auditFile,
  };
  server.tool = (name, ...rest) => {
    const flag = TOOL_CONFIG_FLAGS[name];
    if (!registerAll && flag && cfg.socialV2?.tools?.[flag] === false) {
      return undefined;
    }
    const handlerIndex = rest.length - 1;
    const handler = wrapAbilityHandler(name, rest[handlerIndex], moduleGate);
    if (qqIntegrationEnabled && requiresQqIntegration(name)) {
      rest[handlerIndex] = (...args) => qqIntegrationEnabled() ? handler(...args) : {
        isError: true, content: [{ type: 'text', text: 'QQ 接入已关闭。可在 Cetvia 功能页重新开启。' }],
      };
      const tool = registerTool(name, ...rest);
      qqTools.push(tool);
      return tool;
    }
    rest[handlerIndex] = handler;
    return registerTool(name, ...rest);
  };
}

// PANEL_SAY_V1：她手里有两个出口——qq_send_message 发 QQ、qq_say_panel 发面板。
// 主人明确要的是这个模型：她自己决定这句话从哪个通道出去。
server.tool(
  'qq_say_panel',
  '把一句话发到 Cetvia 面板（电脑那边的聊天窗口），不会发到 QQ。用于你想在面板里回话、而主人正在面板上跟你说话的时候。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（通常就是主人私聊）'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    message: z.string().describe('要显示在面板里的话')
  },
  async ({ key, token, message }) => {
    try {
      const data = await agentApi('/api/send/panel', {
        method: 'POST',
        body: JSON.stringify({ key, message: String(message ?? '') }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发到面板失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_status',
  '查询 QQ 机器人登录状态与账号信息（只读）。',
  {},
  async () => {
    try {
      const login = await onebot('get_login_info');
      let status = {};
      try { status = await onebot('get_status'); } catch {}
      return { content: [{ type: 'text', text: serializeModelData({ ...login, online: status.online, good: status.good }) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 改自己的昵称：写操作，但闸门在桥接端点里（仅管理员私聊 + 冷却 + 名字校验）。
// 这里只做参数转发，别在 MCP 侧另写一套校验——两套口径迟早会漂移。
if (getConfig().selfRename?.enabled !== false) {
  server.tool(
    'qq_set_nickname',
    '改你自己（QQ 机器人账号）的昵称。这是写操作：默认一天只能改一次，且只有管理员私聊可用；昵称 1~24 个字符，不能含链接、@、纯数字或敏感信息。想换名字时先跟主人说一句再改，别偷偷改；改完把新名字告诉他。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      nickname: z.string().describe('新昵称，1~24 个字符')
    },
    async ({ key, token, nickname }) => {
      try {
        const data = await agentApi('/api/self/nickname', {
          method: 'POST',
          body: JSON.stringify({ key, nickname: String(nickname ?? '') }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `改昵称失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// 看屏幕：只读截图，只有管理员私聊能用（桥接端点里做的边界）。
// 图片按 MCP 的 image content 直接返回，模型看到的是画面本身，不是路径。
if (getConfig().selfScreenshot?.enabled !== false) {
  server.tool(
    'pc_screenshot',
    '截取主人电脑当前的屏幕画面，图片会直接展示给你看；同时会存一份到 pc-work\\shots，需要给主人看时用 qq_send_image 把这个 path 发出去。只读操作；只有管理员私聊能用，群里或别人私聊让你看屏幕时要拒绝并说明原因。一次只截一张，别连拍。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
    },
    async ({ key, token }) => {
      try {
        const data = await agentApi('/api/self/screenshot', {
          method: 'POST',
          body: JSON.stringify({ key }),
          headers: { 'x-agent-token': token },
          timeoutMs: 30000
        });
        return {
          content: [
            { type: 'text', text: serializeModelData({ ok: data.ok, bytes: data.bytes, capturedAt: data.capturedAt }) },
            { type: 'image', data: data.data, mimeType: data.mimeType }
          ]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `看屏幕失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// ── 用主人的电脑：跑 PowerShell / 读写文件 / 真上网 ────────────────────────
// 这是最危险的一类能力，所以边界全部写死在这里：
//   1) 只有管理员私聊能用（群里、别人私聊一律拒绝）；
//   2) 命令里有「毁灭性/提权/凭据」关键词直接拒（deny 白纸黑字，不靠模型自觉）；
//   3) 只允许在指定工作目录下跑，超时 30 秒，输出截断，全部写审计日志；
//   4) 一小时最多 30 条，防止她一个念头刷爆机器。
const PC_ALLOW_DIR = workspace;
const PC_AUDIT = path.join(ROOT, 'state', 'pc-shell.log');
const PC_DENY = [
  /format\s+[a-z]:/i, /diskpart/i, /bcdedit/i, /cipher\s+\/w/i,
  /shutdown(\.exe)?\s/i, /stop-computer/i, /restart-computer/i,
  /remove-item\s+.*-recurse/i, /rm\s+-rf/i, /del\s+\/[sf]/i, /rd\s+\/s/i,
  /reg\s+(add|delete)/i, /regedit/i, /net\s+user/i, /net\s+localgroup/i,
  /takeown/i, /icacls\s+.*\/grant/i, /set-executionpolicy/i,
  /schtasks\s+\/delete/i, /stop-process/i, /taskkill/i,
  /\.credentials\.yaml/i, /console-token/i, /\.qzone[\\/]creds/i, /\.bili-ai/i, /id_rsa/i
];
let pcCalls = [];
// VOICE_GROUP_V1（2026-11-04 主人要求「群聊权限也放开」）：语音允许私聊 + 白名单群聊，
// 其它能力（pc_* / dy_* 等）仍然只限管理员私聊。
async function voiceGuard(key, token) {
  const cfgNow = getConfig();
  const ownerKey = cfgNow.ownerQQ ? `private:${String(cfgNow.ownerQQ)}` : '';
  if (ownerKey && key === ownerKey) { await pcGuard(key, token); return; }
  // VOICE_WHITELIST_V2（2026-11-17 主人要求「别的聊天和群聊也都放开」）：
  // 白名单私聊与白名单群都放行，仍受 socialV2.voice.enabled 总开关约束。
  const m = /^(group|private):(\d+)$/.exec(String(key || ''));
  const groups = (cfgNow.allow?.groups || []).map((x) => String(x));
  const privs = (cfgNow.allow?.private || []).map((x) => String(x));
  if (m && ((m[1] === 'group' && groups.includes(m[2])) || (m[1] === 'private' && privs.includes(m[2])))) {
    if (cfgNow.socialV2?.voice?.enabled === false) throw new Error('语音能力已关闭（socialV2.voice.enabled=false）');
    return;
  }
  throw new Error('语音只能发在白名单会话里（主人私聊 / 白名单私聊 / 白名单群）');
}

async function pcGuard(key, token) {
  if (localOwner && token === localOwner) return;
  const cfgNow = getConfig();
  const ownerKey = cfgNow.ownerQQ ? `private:${String(cfgNow.ownerQQ)}` : '';
  if (!ownerKey || key !== ownerKey) throw new Error('只有管理员私聊能用主人的电脑');
  if (cfgNow.pc?.enabled === false) throw new Error('电脑能力已关闭（config.pc.enabled=false）');
  if (typeof token !== 'string' || !token.trim()) throw new Error('需要有效的管理员会话令牌');
  await agentApi('/api/socialV2/state?key=' + encodeURIComponent(key), { headers: { 'x-agent-token': token } });
  const now = Date.now();
  // 每小时上限可配；默认 0 = 不限（主人要求解除限制）。
  const maxPerHour = Number(cfgNow.pc?.maxPerHour ?? 0);
  if (maxPerHour > 0) {
    pcCalls = pcCalls.filter((t) => now - t < 3600 * 1000);
    if (pcCalls.length >= maxPerHour) throw new Error(`一小时内用得够多了（${maxPerHour} 条）`);
    pcCalls.push(now);
  }
}
function pcAudit(line) {
  try { fs.appendFileSync(PC_AUDIT, `[${new Date().toISOString()}] ${line}\n`, 'utf8'); } catch {}
}
if (getConfig().pc?.enabled !== false) {
  // 抖音私信：由她自己回（走她自己登录的浏览器，不经过插件人格）
  server.tool(
    'dy_dm_reply',
    '抖音私信回复：把你想说的话发到抖音和主人的会话里。只有主人私聊可用；一次一条、别太长。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      to: z.string().optional().describe('发给谁（抖音会话里的名字），默认「爸」'),
      text: z.string().describe('要发送的话，尽量一条说完（≤200 字）')
    },
    async ({ key, token, to, text }) => {
      try {
        await pcGuard(key, token);
        const body = String(text || '').trim();
        if (!body) throw new Error('内容不能为空');
        if (Array.from(body).length > 200) throw new Error('太长了，抖音私信一条别超过 200 字');
        const out = execFileSync(process.execPath, [path.join(helpers, 'douyin-im.mjs'), 'send', '--to', String(to || '爸').trim() || '爸', '--text', body, '--go'], {
          env: helperEnv,
          encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024
        });
        const line = String(out).trim().split('\n').filter(Boolean).pop() || '';
        return { content: [{ type: 'text', text: '抖音私信：' + line }] };
      } catch (error) {
        const detail = [error?.message, error?.stdout, error?.stderr].filter(Boolean).join(' | ');
        return { content: [{ type: 'text', text: '发抖音私信失败：' + String(detail).slice(0, 300) }], isError: true };
      }
    }
  );

  server.tool(
    'pc_shell',
    '执行一条 PowerShell 命令。必须来自已授权的管理员会话。运行前确认具体操作和影响范围。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      command: z.string().describe('要执行的 PowerShell 命令；尽量用只读/可逆的操作')
    },
    async ({ key, token, command }) => {
      try {
        await pcGuard(key, token);
        const cmd = String(command ?? '').trim();
        if (!cmd) throw new Error('命令不能为空');
        if (Array.from(cmd).length > 1200) throw new Error('命令太长（≤1200 字）');
        // 默认仍拦毁灭性命令；主人可以在 config.pc.dangerousAllowed=true 彻底放开。
        if (getConfig().pc?.dangerousAllowed !== true) {
          for (const re of PC_DENY) {
            if (re.test(cmd)) throw new Error(`命令命中危险模式（${re}），已拒绝执行`);
          }
        }
        fs.mkdirSync(PC_ALLOW_DIR, { recursive: true });
        pcAudit(`RUN ${cmd}`);
        let out = '';
        try {
          // 中文乱码的根因：powershell.exe 默认按系统代码页（GBK）输出，node 按 UTF-8 解。
          // 改成 -EncodedCommand（UTF-16LE base64，绕开 argv 编码）并在脚本里强制 UTF-8 输出。
          const wrapped = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${cmd}`;
          const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
          out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
            cwd: PC_ALLOW_DIR, encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024
          });
        } catch (error) {
          const detail = [String(error?.stdout ?? ''), String(error?.stderr ?? '')].filter(Boolean).join('\n').trim();
          throw new Error(`命令执行失败（可能触发保护）：${String(error?.message ?? '').slice(0, 160)}${detail ? `\n--- 输出 ---\n${detail.slice(-800)}` : ''}`);
        }
        const body = String(out ?? '').trim() || '（命令执行成功，没有输出）';
        return { content: [{ type: 'text', text: body.length > 6000 ? `${body.slice(0, 6000)}\n…（输出过长，已截断）` : body }] };
      } catch (error) {
        pcAudit(`FAIL ${String(error?.message ?? error).slice(0, 200)}`);
        return { content: [{ type: 'text', text: `执行失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'pc_browse',
    '用主人电脑上的浏览器打开一个网页并把正文读回来（只读，不点赞不发帖）。适合需要登录态或 JS 渲染的页面；普通网页先用 web_fetch 更快。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      url: z.string().describe('http/https 网址')
    },
    async ({ key, token, url }) => {
      try {
        await pcGuard(key, token);
        const target = String(url ?? '').trim();
        if (!/^https?:\/\//i.test(target)) throw new Error('只接受 http/https 网址');
        if (/^(https?:\/\/)(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost)/i.test(target)) throw new Error('不允许访问内网地址');
        fs.mkdirSync(PC_ALLOW_DIR, { recursive: true });
        pcAudit(`BROWSE ${target}`);
        const script = [
          "$ErrorActionPreference='Continue'",
          `$url='${target.replace(/'/g, "''")}'`,
          '$tmp=Join-Path $env:TEMP ("pcbrowse-"+[guid]::NewGuid().ToString("N")+".txt")',
          '$edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"',
          '$profile=Join-Path $env:TEMP "pcbrowse-profile"',
          '& $edge --headless=new --disable-gpu --no-first-run --no-default-browser-check --disable-sync --profile-directory=Default --user-data-dir=$profile --virtual-time-budget=8000 --dump-dom $url 2>$null | Out-File -FilePath $tmp -Encoding UTF8',
          'if(Test-Path $tmp){ Get-Content $tmp -Raw; Remove-Item $tmp -Force } else { "（没有取到内容）" }'
        ].join('; ');
        const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
          cwd: PC_ALLOW_DIR, encoding: 'utf8', timeout: 180000, windowsHide: true, maxBuffer: 8 * 1024 * 1024
        });
        const text = String(out ?? '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const body = text || '（页面没有可读文字）';
        return { content: [{ type: 'text', text: body.length > 6000 ? `${body.slice(0, 6000)}\n…（已截断）` : body }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `打开网页失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// 鼠标键盘：让她能真的操作这台电脑（先截图看清位置，再动手）。
let pcControlCalls = [];
const PC_CONTROL_LIMIT = 60; // 每小时最多 60 次操作
if (getConfig().pc?.enabled !== false) {
  server.tool(
    'pc_control',
    '操作主人电脑的鼠标和键盘：click 点击坐标、move 移动、type 输入文字（支持中文，走剪贴板）、key 按组合键（如 "ctrl+s"/"enter"/"win"/"alt+tab"）、scroll 滚动。只有管理员私聊能用。动手前先用 pc_screenshot 看清屏幕；点之前确认坐标；不确定就先问主人。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      action: z.enum(['click', 'move', 'type', 'key', 'scroll']).describe('动作类型'),
      x: z.number().optional().describe('click/move 的 x 坐标'),
      y: z.number().optional().describe('click/move 的 y 坐标'),
      button: z.enum(['left', 'right']).optional().describe('click 用哪个键，默认 left'),
      double: z.boolean().optional().describe('click 是否双击'),
      text: z.string().optional().describe('type 要输入的文字'),
      combo: z.string().optional().describe('key 的组合键，如 ctrl+s / enter / win / alt+tab'),
      amount: z.number().optional().describe('scroll 滚动量，正数向上')
    },
    async ({ key, token, action, x, y, button, double, text, combo, amount }) => {
      try {
        await pcGuard(key, token);
        const now = Date.now();
        const maxCtrl = Number(getConfig().pc?.maxControlPerHour ?? 0);
        if (maxCtrl > 0) {
          pcControlCalls = pcControlCalls.filter((t) => now - t < 3600 * 1000);
          if (pcControlCalls.length >= maxCtrl) throw new Error(`一小时内操作太频繁了（${maxCtrl} 次）`);
          pcControlCalls.push(now);
        }

        let body = '';
        if (action === 'click' || action === 'move') {
          if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new Error('需要 x 和 y 坐标');
          const bx = Math.round(Number(x));
          const by = Math.round(Number(y));
          if (action === 'move') body = `[void][W.U]::SetCursorPos(${bx}, ${by})`;
          else {
            const down = button === 'right' ? '0x0008' : '0x0002';
            const up = button === 'right' ? '0x0010' : '0x0004';
            const times = double ? 2 : 1;
            body = `[void][W.U]::SetCursorPos(${bx}, ${by}); Start-Sleep -Milliseconds 80; ` +
              Array.from({ length: times }).map(() => `[W.U]::mouse_event(${down},0,0,0,[IntPtr]::Zero); [W.U]::mouse_event(${up},0,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds 60;`).join(' ');
          }
        } else if (action === 'type') {
          const t = String(text ?? '');
          if (!t) throw new Error('type 需要 text');
          const escaped = t.replace(/'/g, "''");
          body = `Set-Clipboard -Value '${escaped}'; Start-Sleep -Milliseconds 120; [System.Windows.Forms.SendKeys]::SendWait('^v')`;
        } else if (action === 'key') {
          const c = String(combo ?? '').trim().toLowerCase();
          if (!c) throw new Error('key 需要 combo');
          const map = { '+': '{ADD}', '^': '{^}', '%': '{%}', '~': '{~}', '(': '{(}', ')': '{)}', '{': '{{}', '}': '{}}', '[': '[', ']': ']' };
          const parts = c.split('+').map((s) => {
            const k = s.trim();
            if (['ctrl', 'control'].includes(k)) return '^';
            if (k === 'alt') return '%';
            if (k === 'shift') return '+';
            if (k === 'win' || k === 'meta') return null;
            if (k === 'enter') return '{ENTER}';
            if (k === 'tab') return '{TAB}';
            if (k === 'esc' || k === 'escape') return '{ESC}';
            if (k === 'space') return ' ';
            if (k === 'up') return '{UP}';
            if (k === 'down') return '{DOWN}';
            if (k === 'left') return '{LEFT}';
            if (k === 'right') return '{RIGHT}';
            if (k === 'backspace') return '{BACKSPACE}';
            return map[k] ?? k.toUpperCase();
          });
          const win = c.includes('win');
          const send = parts.filter(Boolean).join('');
          body = win
            ? `$wshell=New-Object -ComObject WScript.Shell; $wshell.SendKeys('${(c.replace('win+','').replace('win','')).replace(/'/g, "''")}')`
            : `[System.Windows.Forms.SendKeys]::SendWait('${send.replace(/'/g, "''")}')`;
        } else if (action === 'scroll') {
          const amt = Math.round(Number(amount ?? -3));
          body = `$n=${Math.abs(amt)}; for($i=0;$i -lt $n;$i++){ [W.U]::mouse_event(${amt > 0 ? '0x0800' : '0x0800'}, 0, 0, ${amt > 0 ? '120' : '-120'}, [IntPtr]::Zero); Start-Sleep -Milliseconds 30 }`;
        } else {
          throw new Error('不认识的动作');
        }

        const header = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; if(-not ('W.U' -as [type])) { Add-Type -Namespace W -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, System.IntPtr e);
'@ }`;
        const script = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${header}; ${body}; Write-Output 'OK'`;
        const encoded = Buffer.from(script, 'utf16le').toString('base64');
        const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], {
          encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 1024 * 1024
        });
        pcAudit(`CONTROL ${action} ${JSON.stringify({ x, y, button, double, combo, amount }).slice(0, 160)}`);
        return { content: [{ type: 'text', text: `已执行 ${action}。${String(out ?? '').trim().slice(0, 200)}` }] };
      } catch (error) {
        pcAudit(`CONTROL-FAIL ${String(error?.message ?? error).slice(0, 200)}`);
        return { content: [{ type: 'text', text: `操作失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// 听声音：录一段电脑正在播放的声音（WASAPI loopback），本地 whisper 转成文字
const VOICE_DIR = path.join(assets, 'voice');
const VOICE_PY = getConfig().voice?.pythonExecutable ?? path.join(VOICE_DIR, '.venv', 'Scripts', 'python.exe');
const LISTEN_PY = path.join(VOICE_DIR, 'listen.py');
server.tool(
  'pc_listen',
  '听一段主人电脑正在播放的声音（不分来源：B 站、本地视频、浏览器都行），转成文字给你。默认录 6 秒，最多 30 秒。只听外放/系统输出，听不到麦克风，也不是实时。想听清某一段，就让主人先把视频播到那里再说。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    seconds: z.number().optional().describe('录多少秒，默认 6，最多 30')
  },
  async ({ key, token, seconds }) => {
    try {
      await pcGuard(key, token);
      const sec = Math.min(30, Math.max(2, Number(seconds) || 6));
      pcAudit('LISTEN ' + sec + 's');
      // 优先走常驻语音服务（模型常驻内存，几秒就出字）；没起就退回一次性 CLI（要重新加载模型）。
      const vport = Number(getConfig().voice?.port) || 3211;
      try {
        const res = await fetch(`http://127.0.0.1:${vport}/listen?seconds=${sec}`, { signal: AbortSignal.timeout(120000) });
        const data = await res.json();
        if (data?.ok) return { content: [{ type: 'text', text: String(data.text || '（没听清）') }] };
      } catch { /* 服务没起，走下面的 CLI */ }
      if (!fs.existsSync(VOICE_PY)) throw new Error('语音服务未运行，本地 Python 转写也未配置。');
      const out = execFileSync(VOICE_PY, [LISTEN_PY, String(sec)], {
        cwd: VOICE_DIR,
        encoding: 'utf8',
        timeout: 120000,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_XET: '1', HF_ENDPOINT: 'https://hf-mirror.com', WHISPER_MODEL: 'small' }
      });
      const text = String(out ?? '').split('\n').map((l) => l.trim()).find((l) => l.startsWith('TEXT:')) ?? '';
      const body = text.replace(/^TEXT:\s*/, '') || '（没听清）';
      return { content: [{ type: 'text', text: body }] };
    } catch (error) {
      const detail = String(error?.stderr ?? '').slice(-400);
      pcAudit('LISTEN-FAIL ' + String(error?.message ?? error).slice(0, 120));
      return { content: [{ type: 'text', text: `听声音失败：${error?.message ?? error}${detail ? `\n${detail}` : ''}` }], isError: true };
    }
  }
);

// 星座三字段：看某个实体（人物/群/朋友）的事实、最近动态、自己的判断；也能写自己的判断
server.tool(
  'qq_entity_judge',
  '看或写「某个星座（一个人/一个群/一个朋友）」的三栏：事实、最近动态、我的判断。mode=list 列出所有实体；mode=get 看一个（需 name，可带 scope）；mode=set 写自己对这个人的判断（需 name + judgment，只改判断这一栏）。判断是你自己的看法，不是复述事实。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号 或 group:群号'),
    token: z.string().describe('会话令牌'),
    mode: z.enum(['list', 'get', 'set']).describe('list=全部 / get=看一个 / set=写判断'),
    scope: z.string().optional().describe('作用域：owner/self/group/friend，get/set 时可省略（默认跟随当前会话）'),
    name: z.string().optional().describe('实体名，例如「主人」「伙伴」「某某群」'),
    judgment: z.string().optional().describe('mode=set 时你自己对他的判断，≤200 字')
  },
  async ({ key, token, mode, scope, name, judgment }) => {
    try {
      const scopeOf = (k) => (k.startsWith('group:') ? 'group' : (cfgOwnerQQ && k === `private:${cfgOwnerQQ}` ? 'owner' : 'friend'));
      const sc = scope || scopeOf(key);
      if (mode === 'list') {
        const res = await agentApi(`/api/starmap/entities?scope=${encodeURIComponent(sc)}`, {
          method: 'GET', headers: { 'x-agent-token': token }, timeoutMs: 20000
        });
        const list = (res.entities || []).map((e) => `- ${e.name}（${e.fact_count} 条事实）${e.judgment ? '｜我的判断：' + String(e.judgment).slice(0, 40) : ''}`).join('\n');
        return { content: [{ type: 'text', text: list || '（这个作用域下还没有实体）' }] };
      }
      if (mode === 'get') {
        if (!name) throw new Error('mode=get 需要 name');
        const res = await agentApi(`/api/starmap/entities?scope=${encodeURIComponent(sc)}&name=${encodeURIComponent(name)}`, {
          method: 'GET', headers: { 'x-agent-token': token }, timeoutMs: 20000
        });
        if (!res.ok || !res.entity) return { content: [{ type: 'text', text: '没找到这个实体：' + name }] };
        const e = res.entity;
        return { content: [{ type: 'text', text: `【${e.name}】
事实：${e.facts || '（还没有）'}
最近动态：${e.current_status || '（最近没什么）'}
我的判断：${e.judgment || '（我还没写过）'}` }] };
      }
      // set
      if (!name) throw new Error('mode=set 需要 name');
      const text = String(judgment ?? '').trim().slice(0, 200);
      if (!text) throw new Error('judgment 不能为空');
      const res = await agentApi('/api/self/entity-judge', {
        method: 'POST',
        body: JSON.stringify({ key, scope: sc, name, judgment: text }),
        headers: { 'x-agent-token': token },
        timeoutMs: 20000
      });
      return { content: [{ type: 'text', text: res.ok ? `已记下我对「${name}」的判断。` : `写入失败：${res.error || 'unknown'}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `实体操作失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 看自己花了多少钱：本会话 tokens/占比、今日花费、累计花费
server.tool(
  'qq_costs',
  '看你自己花了多少：本会话用了多少 token 和上下文占比、今天花了多少钱、账本累计花费（余额 DSH 不提供，只能问主人）。想省着点时用。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号 或 group:群号'),
    token: z.string().describe('会话令牌')
  },
  async ({ key, token }) => {
    try {
      const res = await agentApi('/api/self/costs?key=' + encodeURIComponent(key), {
        method: 'GET',
        headers: { 'x-agent-token': token },
        timeoutMs: 20000
      });
      const s = res.session || {}, t = res.today || {}, tot = res.total || {};
      return { content: [{ type: 'text', text:
        `本会话：${s.tokens || 0} tokens（上下文 ${s.percent || 0}%）\n` +
        `今天：${res.symbol || '¥'}${t.cost ?? 0}（${t.tokens || 0} tokens / ${t.turns || 0} 轮）\n` +
        `累计：${res.symbol || '¥'}${tot.cost ?? 0}\n` +
        `余额：看不到（DSH 不提供，要问主人）` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查花费失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 连拍看一段画面：录 N 秒、每秒抽一帧，把几帧一起给你看（比单张截图接近「看视频」）
server.tool(
  'pc_watch',
  '看一段连续画面：录主人屏幕 N 秒（3~20 秒），每秒抽一帧，最多给你 8 张连拍画面。它不是录像、也不是实时，但能看出「发生了什么动作」。想听声音就在同一段里加 audio=true（会多花几秒转写）。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    seconds: z.number().optional().describe('录多少秒，默认 6，最多 20'),
    audio: z.boolean().optional().describe('是否同时听这段声音（默认 false）')
  },
  async ({ key, token, seconds, audio }) => {
    try {
      await pcGuard(key, token);
      const sec = Math.min(20, Math.max(3, Number(seconds) || 6));
      pcAudit('WATCH ' + sec + 's');
      const ff = path.join(os.homedir(), '.dsh', 'bili-whale', 'bin', 'ffmpeg.exe');
      if (!fs.existsSync(ff)) throw new Error('找不到 ffmpeg（' + ff + '）');
      const dir = path.join(os.tmpdir(), 'qq-watch-' + process.pid + '-' + Date.now());
      fs.mkdirSync(dir, { recursive: true });
      execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'gdigrab', '-framerate', '2',
        '-t', String(sec), '-i', 'desktop', '-vf', 'fps=1,scale=960:-1', '-q:v', '5',
        path.join(dir, 'f%02d.jpg')], { timeout: (sec + 20) * 1000, windowsHide: true });
      const files = fs.readdirSync(dir).filter((n) => /^f\d+\.jpg$/.test(n)).sort().slice(0, 8);
      if (!files.length) throw new Error('没抽到画面（可能录屏被拦截或屏幕全黑）');
      const content = [{ type: 'text', text: '下面是从这 ' + sec + ' 秒里每秒抽的一帧，按时间顺序：' }];
      files.forEach((name, i) => {
        const buf = fs.readFileSync(path.join(dir, name));
        content.push({ type: 'text', text: '第 ' + (i + 1) + ' 秒：' });
        content.push({ type: 'image', data: buf.toString('base64'), mimeType: 'image/jpeg' });
      });
      if (audio) {
        try {
          const vport = Number(getConfig().voice?.port) || 3211;
          const res = await fetch('http://127.0.0.1:' + vport + '/listen?seconds=' + sec, { signal: AbortSignal.timeout(120000) });
          const data = await res.json();
          if (data && data.ok && data.text) content.push({ type: 'text', text: '这段的声音（转成文字）：' + data.text });
        } catch { content.push({ type: 'text', text: '（这段声音没听到：语音服务没响应）' }); }
      }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      return { content };
    } catch (error) {
      const detail = String(error?.stderr ?? '').slice(-300);
      return { content: [{ type: 'text', text: '连拍失败：' + (error?.message ?? error) + (detail ? '\n' + detail : '') }], isError: true };
    }
  }
);

// 向「电脑」提需求：写进待处理清单并通知主人（她够不到代码/配置时用这个）
server.tool(
  'qq_ask_computer',
  '给「电脑」提一个需求或问题（相当于给她写的信）：会记进电脑的待处理清单，并通知主人。用于「想改某个设置、想加某个能力、想问某个技术问题」——你自己办不到的事走这里。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    text: z.string().describe('需求正文，写清「现在是什么、希望改成什么」，≤500 字')
  },
  async ({ key, token, text }) => {
    try {
      const content = String(text ?? '').trim();
      if (!content) throw new Error('想让我做什么？');
      await agentApi('/api/self/ask-computer', {
        method: 'POST',
        headers: { 'x-agent-token': token },
        body: JSON.stringify({ key, text: content.slice(0, 500) }),
        timeoutMs: 30000
      });
      return { content: [{ type: 'text', text: '记下了，也通知主人了。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '提需求失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

// ── 抖音：通用页面助手（独立登录 profile，登录态持久化） ─────────────────
const DY_PROFILE_MAIN = profile;

// 抖音专用：只维护一个常驻浏览器（同一个 profile + 固定调试端口），工具都连它。
// 反复开关浏览器是上次触发风控的原因之一，这里改成复用。
const DY_PORT_FILE = path.join(profile, 'cdp-port.txt');
const dyVisibleProfile = path.join(profile, 'cetvia-visible');
const dyVisiblePortFile = path.join(dyVisibleProfile, 'DevToolsActivePort');
let dyStartingBrowser = null;
let dyStartingVisible = null;

async function dyBrowserPort() {
  let port;
  try { port = Number(fs.readFileSync(DY_PORT_FILE, 'utf8').trim()); } catch { return 0; }
  return Number.isInteger(port) && port > 0 && port <= 65535 && await dynPortAlive(port) ? port : 0;
}

async function dynPortAlive(port) {
  return Boolean(await dyBrowserVersion(port));
}

async function dyBrowserVersion(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return;
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/json/version', { signal: AbortSignal.timeout(2000) });
    const version = r.ok && await r.json();
    if (version && localDouyinDebuggerUrl(version.webSocketDebuggerUrl, port, 'browser')) return version;
  } catch {}
}

function dyHasWindow(version) {
  return !!version?.['User-Agent'] && !/headless/i.test(version['User-Agent'] + ' ' + version.Browser);
}

async function dyVisiblePort() {
  let lines;
  try { lines = fs.readFileSync(dyVisiblePortFile, 'utf8').trim().split(/\r?\n/); } catch { return 0; }
  const port = Number(lines[0]);
  const version = await dyBrowserVersion(port);
  return dyHasWindow(version) && new URL(version.webSocketDebuggerUrl).pathname === lines[1] ? port : 0;
}

// A watcher may own the original logged-in profile in headless mode. Never stop it
// or launch a second Edge against the same locked profile.
function checkDouyinForegroundAllowed() {
  if (localDirectory && fs.existsSync(path.join(localDirectory, 'desktop', 'temp', 'fullscreen-quiet.active'))) {
    throw Error('其他应用正在全屏，抖音已保持在后台。退出全屏后可重新打开。');
  }
}

function dyLaunchVisible(directory) {
  const edge = findEdgeExe();
  if (!edge) throw Error('找不到 Edge 浏览器');
  return spawn(edge, ['--user-data-dir=' + directory, '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--new-window', 'about:blank'], { stdio: 'ignore', detached: true, windowsHide: false });
}

async function dyHumanPort(sharedPort) {
  const running = await dyVisiblePort();
  if (running) return running;
  if (dyHasWindow(await dyBrowserVersion(sharedPort))) return sharedPort;
  if (dyStartingVisible) return dyStartingVisible;
  dyStartingVisible = (async () => {
    fs.mkdirSync(dyVisibleProfile, { recursive: true });
    checkDouyinForegroundAllowed();
    const child = (launchVisibleDouyin || dyLaunchVisible)(dyVisibleProfile);
    let failed = false;
    child.once('error', () => { failed = true; });
    child.unref();
    const deadline = Date.now() + 12000;
    while (!failed && Date.now() < deadline) {
      const port = await dyVisiblePort();
      if (port) return port;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw Error('无法打开可见的抖音专用窗口，请稍后重试登录。');
  })();
  try { return await dyStartingVisible; } finally { dyStartingVisible = undefined; }
}

async function dyShowTab(port, id) {
  checkDouyinForegroundAllowed();
  const response = await fetch('http://127.0.0.1:' + port + '/json/activate/' + encodeURIComponent(id),
    { signal: AbortSignal.timeout(2000) });
  if (!response.ok) throw Error('抖音窗口未打开，请调用 dy_login 后重试。');
}

async function dyStartBrowser() {
  if (dyStartingBrowser) return dyStartingBrowser;
  dyStartingBrowser = (async () => {
    const existing = await dyBrowserPort();
    if (existing) return existing;
    const edge = findEdgeExe();
    if (!edge) throw new Error('找不到 Edge 浏览器');
    fs.mkdirSync(DY_PROFILE_MAIN, { recursive: true });
    const port = 9500 + Math.floor(Math.random() * 40);
    const args = ['--user-data-dir=' + DY_PROFILE_MAIN, '--no-first-run', '--no-default-browser-check', '--disable-gpu',
      '--headless=new', '--window-size=1100,900', '--remote-debugging-port=' + port, 'about:blank'];
    const child = spawn(edge, args, { stdio: 'ignore', detached: true, windowsHide: true });
    let launchError;
    child.once('error', (error) => { launchError = error; });
    child.unref();
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (launchError) throw new Error('无法启动抖音浏览器');
      const shared = await dyBrowserPort();
      if (shared) return shared;
      if (await dynPortAlive(port)) {
        fs.writeFileSync(DY_PORT_FILE, String(port), 'utf8');
        return port;
      }
    }
    throw new Error('抖音浏览器启动超时，请关闭抖音专用窗口后重试');
  })();
  try { return await dyStartingBrowser; } finally { dyStartingBrowser = null; }
}

let dyChallengeTab;
let blockedSearch;
function publishSearchReceipt(receipt) {
  if (!searchReceiptFile) return;
  const parent = path.dirname(searchReceiptFile);
  const temp = path.join(parent, '.search-' + crypto.randomUUID() + '.tmp');
  try {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (path.relative(parent, fs.realpathSync.native(parent))) return;
    fs.writeFileSync(temp, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, searchReceiptFile);
  } catch { /* The normal search and its in-process recovery remain available. */ }
  finally { try { fs.unlinkSync(temp); } catch {} }
}
function requireSearch(id, key) {
  if (!blockedSearch || blockedSearch.id !== id || blockedSearch.key !== key ||
      Date.now() - blockedSearch.at > 15 * 60_000 || dyChallengeTab?.url !== blockedSearch.url) {
    throw Error('这次搜索已过期，请重新搜索。');
  }
  return blockedSearch;
}
async function dyWithReadPage(url, read, { interactive = false } = {}) {
  const port = await dyVisiblePort() || await dyBrowserPort() || await dyStartBrowser();
  const endpoint = 'http://127.0.0.1:' + port;
  let target;
  if (interactive && dyChallengeTab) {
    const saved = dyChallengeTab;
    const tabs = saved.port === port ? await (await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(3000) })).json() : [];
    const existing = tabs.find((tab) => tab.id === saved.id && tab.type === 'page');
    const current = existing && URL.canParse(existing.url) ? new URL(existing.url) : null;
    const original = new URL(saved.url);
    if (!current || current.origin !== original.origin || (current.pathname.replace(/\/$/, '') !== original.pathname &&
        !/^\/(?:passport|login|captcha|verify)(?:\/|$)/.test(current.pathname))) {
      if (dyChallengeTab === saved) dyChallengeTab = undefined;
    } else if (saved.url === url) {
      if (saved.busy) throw Error('正在读取同一抖音页面，请稍后重试。');
      saved.busy = true;
      target = existing;
    }
  }
  if (!target) {
    target = await createDouyinBackgroundTab(port, url);
  }
  const id = typeof target?.id === 'string' ? target.id : '';
  const retained = dyChallengeTab?.id === id && dyChallengeTab.port === port ? dyChallengeTab : undefined;
  let connection;
  try {
    if (!id || !localDouyinDebuggerUrl(target.webSocketDebuggerUrl, port, 'page')) throw new Error('抖音浏览器没有返回页面连接');
    connection = await connectDouyinDevTools(target.webSocketDebuggerUrl);
    const matchLocation = douyinPageLocationGuard(url);
    const redirected = interactive ? `(${douyinRedirectIssue})()` : 'undefined';
    return await read({
      async resumeHiddenVideo() {
        if (retained?.presented) return;
        const stalled = await connection.evaluate(`(${matchLocation}) && document.visibilityState === 'hidden' && document.querySelector('video')?.readyState < 2`);
        // A hidden Chromium tab can defer media until it receives page-level focus.
        // This command applies to its renderer only and never selects the tab.
        if (stalled) await connection.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      },
      async send(method, params) {
        if (!await connection.evaluate(matchLocation)) throw Error('抖音作品页面已切换，请重新打开作品。');
        return connection.send(method, params);
      },
      evaluate: (script) => connection.evaluate(`(${matchLocation}) ? (${script}) : ${redirected}`),
      async scroll(target) {
        if (!await connection.evaluate(matchLocation)) return false;
        await connection.scroll(target);
        return true;
      },
      async screenshot() {
        if (!await connection.evaluate(matchLocation)) return '';
        const image = await connection.screenshot();
        return await connection.evaluate(matchLocation) ? image : '';
      }
    });
  } catch (error) {
    if (interactive && id && error.code === 'DOUYIN_WEB_ACTION_REQUIRED') {
      const previous = dyChallengeTab;
      if (!previous?.busy || retained) {
        dyChallengeTab = { ...retained, port, id, url, busy: false };
        if (previous && !previous.presented && (previous.port !== port || previous.id !== id)) {
          await fetch('http://127.0.0.1:' + previous.port + '/json/close/' + encodeURIComponent(previous.id),
            { signal: AbortSignal.timeout(2000) }).catch(() => {});
        }
      }
      throw Object.assign(Error(error.message + '。请打开抖音验证窗口，完成验证后再试。'), { code: error.code });
    }
    throw error;
  } finally {
    try { connection?.close(); } catch {}
    if (dyChallengeTab?.port === port && dyChallengeTab.id === id && dyChallengeTab.busy) dyChallengeTab = undefined;
    if (id && !retained?.presented && (dyChallengeTab?.port !== port || dyChallengeTab.id !== id)) {
      await fetch(endpoint + '/json/close/' + encodeURIComponent(id), { signal: AbortSignal.timeout(2000) }).catch(() => {});
    }
  }
}

async function dyWaitForPage(page, script, isReady, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let state;
  do {
    try { state = await page.evaluate(script); } catch (error) {
      if (!/读取抖音网页内容失败/.test(error.message) || Date.now() >= deadline) throw error;
    }
    if (state && (isReady(state) || douyinPageIssue(state.text))) return state;
    await new Promise((resolve) => setTimeout(resolve, 400));
  } while (Date.now() < deadline);
  return state || {};
}

server.tool(
  'dy_login',
  '仅在主人主动要求打开抖音、登录或处理网页验证时调用。打开专用窗口供主人操作。日常浏览和搜索在后台进行。',
  { key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'), token: z.string().describe('会话令牌'),
    searchTicket: z.string().uuid().optional().describe('从聊天验证按钮收到的搜索编号') },
  async ({ key, token, searchTicket }) => {
    try {
      await pcGuard(key, token);
      if (searchTicket) requireSearch(searchTicket, key);
      checkDouyinForegroundAllowed();
      const port = await dyHumanPort(await dyBrowserPort());
      const endpoint = 'http://127.0.0.1:' + port;
      const tabs = await (await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(3000) })).json();
      const saved = dyChallengeTab;
      if (searchTicket) requireSearch(searchTicket, key);
      if (saved?.busy) throw Error('正在读取该抖音页面，请稍后再打开。');
      const url = saved?.url || 'https://www.douyin.com/';
      let page = saved?.port === port && tabs.find(t => t.id === saved.id && t.type === 'page' && /^https:\/\/www\.douyin\.com\//.test(t.url));
      if (!page && !saved) page = tabs.find(t => t.type === 'page' && t.url === url);
      if (!page) page = await createDouyinBackgroundTab(port, url);
      await dyShowTab(port, page.id);
      if (saved && dyChallengeTab === saved) {
        dyChallengeTab = { port, id: page.id, url, busy: false, presented: true };
        if (saved.port !== port && !saved.presented) {
          await fetch('http://127.0.0.1:' + saved.port + '/json/close/' + encodeURIComponent(saved.id),
            { signal: AbortSignal.timeout(2000) }).catch(() => {});
        }
      }
      return { content: [{ type: 'text', text: '已打开抖音登录窗口（就在主人屏幕上），在里面扫码登录后跟我说一声，之后就能用了。窗口不用关也行。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '打开登录页失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

const dyLists = new Map();
const dyNextBusy = new Set();
function dyRememberList(key, links, query, previous = []) {
  const now = Date.now();
  for (const [id, snapshot] of dyLists) if (snapshot.expires <= now) dyLists.delete(id);
  if (dyLists.size >= 64) dyLists.delete(dyLists.keys().next().value);
  const id = crypto.randomUUID();
  dyLists.set(id, { key, links, query, previous, index: 0, expires: now + 30 * 60_000 });
  return id;
}

function dyListFor(key, list) {
  const snapshot = dyLists.get(list);
  if (!snapshot || snapshot.key !== key || snapshot.expires <= Date.now()) {
    throw Error('这份抖音列表已失效，请重新浏览或搜索。');
  }
  return snapshot;
}

function dyMarkViewed(list, snapshot, n) {
  snapshot.index = n;
  snapshot.expires = Date.now() + 30 * 60_000;
  dyLists.delete(list);
  dyLists.set(list, snapshot);
}
function dyCheckListIssue(state, search = false) {
  const issue = douyinPageIssue(state.text);
  if (!issue || (!search && state.entries?.length)) return;
  throw dyPageError(issue);
}
function dyPageError(issue) {
  const error = Error(issue);
  if (/要求(?:登录|完成网页验证)/.test(issue)) error.code = 'DOUYIN_WEB_ACTION_REQUIRED';
  return error;
}

async function dyReadList({ key, token, query, limit = 5, searchTicket }) {
  try {
    await pcGuard(key, token);
    if (searchTicket) {
      const search = requireSearch(searchTicket, key);
      query = search.query;
      limit = search.limit;
    }
    if (query === '.' || query === '..') throw Error('请输入抖音视频搜索关键词。');
    const target = query ? 'https://www.douyin.com/search/' + encodeURIComponent(query) + '?type=video' : 'https://www.douyin.com/jingxuan';
    const result = await dyWithReadPage(target, async (page) => {
      const state = query
        ? await dyWaitForPage(page, `(${douyinSearchState})()`, (row) => row.entries?.length || row.empty, 14000)
        : await readDouyinFeedPage(page, dyWaitForPage);
      dyCheckListIssue(state, Boolean(query));
      const items = new Map();
      for (const entry of state.entries || []) {
        const url = douyinVideoUrl(entry.href);
        if (url && !items.get(url)) items.set(url, String(entry.title || '').slice(0, 100));
      }
      if (!items.size) {
        if (query && state.empty) return { content: [{ type: 'text', text: '抖音没有找到与「' + query + '」相关的视频。' }], _meta: { cetviaResultCount: 0 } };
        throw Error(query ? '搜索页暂未显示可打开的视频，请稍后重试。' : '精选页暂未显示可打开的视频，请稍后重试。');
      }
      const list = dyRememberList(key, [...items.keys()], query);
      const entries = [...items].slice(0, limit).map(([url, title], index) =>
        (index + 1) + '. ' + [title, url].filter(Boolean).join('\n'));
      const text = [(query ? '抖音搜索「' + query + '」' : '抖音精选'), ...entries,
        '列表编号 ' + list + '。本次显示 ' + entries.length + ' 条，共可打开 ' + items.size + ' 条。' +
        '选一条用 dy_view(list, index)，序号从 1 开始；继续看用 dy_next。'].join('\n');
      const content = [{ type: 'text', text }];
      const screenshot = await page.screenshot().catch(() => '');
      if (screenshot) content.push({ type: 'image', data: screenshot, mimeType: 'image/png' });
      return { content, _meta: { cetviaResultCount: entries.length } };
    }, { interactive: true });
    if (blockedSearch?.key === key && blockedSearch.url === target) {
      blockedSearch = undefined;
      publishSearchReceipt({});
    }
    return result;
  } catch (error) {
    const blocked = Boolean(query && error?.code === 'DOUYIN_WEB_ACTION_REQUIRED');
    let receipt;
    const url = query && 'https://www.douyin.com/search/' + encodeURIComponent(query) + '?type=video';
    if (blocked && dyChallengeTab?.url === url) {
      receipt = { id: crypto.randomUUID(), query, at: Date.now() };
      blockedSearch = { ...receipt, key, url, limit };
      publishSearchReceipt({ id: receipt.id, at: receipt.at, length: query.length,
        digest: crypto.createHash('sha256').update(receipt.id + query).digest('hex') });
    }
    return { content: [{ type: 'text', text: (query ? '搜索抖音「' + query + '」失败：' : '浏览抖音失败：') + (error?.message ?? error) +
      (receipt ? ' 搜索编号 ' + receipt.id + '。' : '') }],
      ...(receipt ? { _meta: { cetviaSearchVerification: receipt.id } } : {}), isError: true };
  }
}

const dyListSession = { key: z.string().describe('管理员私聊会话 key'), token: z.string().describe('会话令牌') };
const dyKeyword = z.string().trim().min(1).max(100).describe('要在抖音搜索的视频关键词');
server.tool(
  'dy_search',
  '按关键词搜索抖音视频，返回作品标题、链接及列表编号。主人想搜某个话题时调用，选中结果后用 dy_view 打开。',
  { ...dyListSession, query: dyKeyword.optional(), searchTicket: z.string().uuid().optional().describe('继续被验证打断的原搜索时使用，按原关键词和条数恢复'),
    limit: z.number().int().min(1).max(10).optional().describe('最多展示几条结果，默认 5') },
  args => args.query || args.searchTicket ? dyReadList(args) :
    Promise.resolve({ isError: true, content: [{ type: 'text', text: '请输入搜索关键词。' }] })
);
server.tool(
  'dy_feed',
  '浏览抖音精选并返回可观看的作品列表。保留 query 参数兼容关键词搜索。选中结果用 dy_view，继续看下一条用 dy_next。',
  { ...dyListSession, query: dyKeyword.optional() },
  dyReadList
);

server.tool(
  'dy_comments',
  '读一条抖音视频的评论区：返回热评文字（前若干条）。想知道大家在聊什么时用。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    url: z.string().describe('抖音视频的完整分享文字、短链或视频链接')
  },
  async ({ key, token, url }) => {
    try {
      await pcGuard(key, token);
      const videoUrl = await resolveDouyinVideo(url, { userAgent: DY_UA });
      return await dyWithReadPage(videoUrl, async (page) => {
        const script = `(${douyinCommentsState})()`;
        const hasComments = (state) => state.lines?.length || state.blank;
        let state = await dyWaitForPage(page, script, (current) => current.hasButton || hasComments(current), 8000);
        if (state.hasButton) {
          await page.evaluate(`(${douyinCommentsState})(true)`);
          state = await dyWaitForPage(page, script, hasComments, 8000);
        }
        if (state.lines?.length) {
          return { content: [{ type: 'text', text: '评论区\n' + state.lines.join('\n').slice(0, 1600) }] };
        }
        if (state.blank) return { content: [{ type: 'text', text: '这条视频暂无评论。' }] };
        throw dyPageError(douyinPageIssue([state.panelText, state.text].filter(Boolean).join(' ')) || '这次没有读到评论区，请确认视频可播放后重试');
      }, { interactive: true });
    } catch (error) {
      return { content: [{ type: 'text', text: '读评论失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

// ── 抖音评论：先写草稿给主人看，说「发」再真的发 ──────────────────────
const DY_COMMENT_FILE = path.join(path.dirname(profile), 'douyin-comments.json');
function readDyComments() {
  try { return JSON.parse(fs.readFileSync(DY_COMMENT_FILE, 'utf8')) || { drafts: [], history: [] }; } catch { return { drafts: [], history: [] }; }
}
function writeDyComments(obj) {
  fs.mkdirSync(path.dirname(DY_COMMENT_FILE), { recursive: true });
  fs.writeFileSync(DY_COMMENT_FILE, JSON.stringify(obj, null, 2), 'utf8');
}
function dyOwnerName() {
  const cfg = getConfig();
  return String(cfg.douyin?.ownerName || cfg.bili?.owner?.name || '').trim();
}

server.tool(
  'dy_comment_draft',
  '写一条抖音评论草稿（不会发出去）。写好后把原文发给主人，等他说「发」再调 dy_comment_post。一天最多 3 条。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    url: z.string().describe('抖音视频链接'),
    text: z.string().describe('评论正文，最多 80 字，不要带链接'),
    atOwner: z.boolean().optional().describe('是否在开头 @ 主人，默认 true')
  },
  async ({ key, token, url, text, atOwner }) => {
    try {
      await pcGuard(key, token);
      const raw = String(url || '').trim();
      let finalUrl = raw;
      try {
        const r = await fetch(raw, { redirect: 'follow', headers: { 'user-agent': DY_UA }, signal: AbortSignal.timeout(15000) });
        finalUrl = r.url || raw; await r.arrayBuffer().catch(() => {});
      } catch {}
      const m = /video\/(\d{6,})/.exec(finalUrl);
      if (!m) throw new Error('这不是一条视频链接');
      let body = String(text || '').trim();
      if (!body) throw new Error('评论不能为空');
      const wantAt = atOwner !== false;
      const name = dyOwnerName();
      if (wantAt && name && !body.startsWith('@' + name)) body = '@' + name + ' ' + body;
      if (Array.from(body).length > 80) throw new Error('评论超过 80 字了，再短一点');
      const store = readDyComments();
      const id = crypto.randomUUID().slice(0, 8);
      store.drafts = [...(store.drafts ?? []), { id, vid: m[1], text: body, createdAt: Date.now() }].slice(-10);
      writeDyComments(store);
      return { content: [{ type: 'text', text: '草稿已存：id=' + id + '\n' + body + '\n\n把它原文发给主人，等他说「发」再调用 dy_comment_post(id=' + id + ')。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '存草稿失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

server.tool(
  'dy_comment_post',
  '把一条给主人看过的抖音评论草稿真的发出去（公开动作）。只有主人明确说「发」之后才能调用；一天最多 3 条；发完会自查是否真的显示出来。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    id: z.string().describe('草稿 id（来自 dy_comment_draft）')
  },
  async ({ key, token, id }) => {
    try {
      await pcGuard(key, token);
      const store = readDyComments();
      const draft = (store.drafts ?? []).find((d) => d.id === String(id ?? '').trim());
      if (!draft) throw new Error('没有这条草稿（可能已发过或已作废）');
      if (Date.now() - Number(draft.createdAt) > 24 * 3600 * 1000) throw new Error('草稿超过 24 小时，重新写一条');
      const day = new Date().toISOString().slice(0, 10);
      const todayCount = (store.history ?? []).filter((h) => new Date(h.at).toISOString().slice(0, 10) === day).length;
      if (todayCount >= 3) throw new Error('今天已经发过 3 条抖音评论了，明天再说');
      const visible = await dyWithReadPage('https://www.douyin.com/video/' + draft.vid, async page => {
        await new Promise(resolve => setTimeout(resolve, 8000));
        // 找评论输入框（contenteditable 或带「留下你的精彩评论」占位）
        // COMMENT_INPUT_V2：等评论框出现（它常是懒加载），按优先级找，然后真鼠标点击 + 真回车
        let box = null;
        for (let i = 0; i < 40 && !box; i += 1) {
          box = await page.evaluate(`(() => {
            const cands = [
              ...document.querySelectorAll('.comment-input-inner-container [contenteditable="true"]'),
              ...document.querySelectorAll('.comment-input-inner-container'),
              ...document.querySelectorAll('[data-e2e="comment-input"]'),
              ...document.querySelectorAll('[class*="comment-input"]'),
              ...document.querySelectorAll('[contenteditable="true"],textarea')
            ];
            for (const e of cands) {
              const r = e.getBoundingClientRect();
              if (r.width > 40 && r.height > 12) {
                // COMMENT_SCROLL_V1：评论框常常在视口下方（评论面板在页面底部），先滚进来再点
                try { e.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
                const r2 = e.getBoundingClientRect();
                const y = Math.round(r2.y + r2.height / 2);
                if (y >= 0 && y <= innerHeight) return { x: Math.round(r2.x + r2.width / 2), y };
              }
            }
            return null;
          })()`);
          if (!box) await new Promise((r) => setTimeout(r, 500));
        }
        if (!box) throw new Error('没找到评论输入框（可能未登录或评论区没展开）');
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        for (const t of ['mousePressed', 'mouseReleased']) {
          await page.send('Input.dispatchMouseEvent', { type: t, x: box.x, y: box.y, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 100));
        }
        await new Promise((r) => setTimeout(r, 400));
        await page.send('Input.insertText', { text: draft.text });
        await new Promise((r) => setTimeout(r, 700));
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await new Promise((r) => setTimeout(r, 4000));
        // 自查：重新读评论区，看正文前 8 个字在不在
        const probe = draft.text.slice(0, 8);
        const text = await page.evaluate("(() => (document.body.innerText||'').replace(/\\s+/g,' '))()");
        return String(text || '').includes(probe);
      });
      store.drafts = (store.drafts ?? []).filter((d) => d.id !== draft.id);
      store.history = [...(store.history ?? []), { id: draft.id, vid: draft.vid, text: draft.text, at: Date.now(), visible }].slice(-50);
      writeDyComments(store);
      return { content: [{ type: 'text', text: visible ? '发了，评论区能查到 ✓' : '发出去了，但刚刷新没看到——可能被吞或还在审核，别当成功。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '发抖音评论失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

// 抖音视频读取使用专用 Edge 资料目录和临时标签页。
const DY_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function findEdgeExe() {
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  return cands.find((p) => fs.existsSync(p)) || '';
}

  // VIDEO_SAVE_V1（2026-11-20 主人要「用 gemini 看完整视频」）：
  // 把抖音视频下载成本地 mp4，再交给 gemini_see(video=...)，这样看的是整条片子而不是三帧。
  // 做法：复用已登录的主浏览器（同 dy_view）取出 video.currentSrc，再带 Referer/UA 直连下载。
  async function dyGrabVideoSrc(url) {
    return dyWithReadPage(url, async page => {
      await new Promise(resolve => setTimeout(resolve, 7000));
      for (let attempt = 0; attempt < 20; attempt++) {
        const src = await page.evaluate("(() => { const video = document.querySelector('video'); if (!video) return ''; if (video.paused) { video.muted = true; video.play().catch(() => {}); } return video.currentSrc || video.src || ''; })()");
        if (src) return src;
        if (!attempt) await page.resumeHiddenVideo();
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw Error('拿不到视频地址（可能还没加载好）');
    });
  }

  server.tool(
    'video_save',
    '把一条抖音视频下载到本地（完整片子），之后用 gemini_see(video=这个路径) 就能让 AI 看完整视频，而不是只看三帧。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（管理员私聊）'),
      token: z.string().describe('会话令牌'),
      url: z.string().describe('抖音视频链接（v.douyin.com 短链或 /video/数字 都行）')
    },
    async ({ key, token, url }) => {
      try {
        await pcGuard(key, token);
        const raw = String(url || '').trim();
        if (!/^https?:\/\//.test(raw)) throw new Error('需要 http(s) 链接');
        let finalUrl = raw;
        try { const r = await fetch(raw, { redirect: 'follow', headers: { 'user-agent': DY_UA }, signal: AbortSignal.timeout(15000) }); finalUrl = r.url || raw; await r.arrayBuffer().catch(() => {}); } catch {}
        const m = /video\/(\d{6,})/.exec(finalUrl) || /modal_id=(\d+)/.exec(finalUrl);
        if (!m) throw new Error('这不是一条视频链接');
        const videoPage = 'https://www.douyin.com/video/' + m[1];
        const src = await dyGrabVideoSrc(videoPage);
        const dir = path.join(workspace, 'videos');
        fs.mkdirSync(dir, { recursive: true });
        const out = dir + '/dy-' + m[1] + '.mp4';
        const r2 = await fetch(src, { headers: { referer: 'https://www.douyin.com/', 'user-agent': DY_UA }, signal: AbortSignal.timeout(300000) });
        if (!r2.ok) throw new Error('下载失败 HTTP ' + r2.status);
        const buf = Buffer.from(await r2.arrayBuffer());
        fs.writeFileSync(out, buf);
        const mb = Math.round((buf.length / 1048576) * 100) / 100;
        return { content: [{ type: 'text', text: '下载好了：' + out + '（' + mb + ' MB）\n下一步：gemini_see(video="' + out + '", prompt="完整看一遍，说清发生了什么")' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: '下载失败：' + String(error?.message ?? error).slice(0, 200) }], isError: true };
      }
    }
  );


server.tool(
  'dy_view',
  '观看抖音作品并返回标题、时长和最多三张画面。可传分享链接 url；收到抖音私信卡时传联系人 from 和倒数第几张 card；看精选/搜索中的下一条时传 dy_feed 返回的 list 和序号 index。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    url: z.string().trim().min(1).optional().describe('抖音分享文字、短链或作品链接'),
    from: z.string().trim().min(1).max(100).optional().describe('分享卡所在抖音会话的完整名称；主人说“我发的”时使用配置的主人昵称或「爸」'),
    card: z.number().int().min(1).max(50).optional().describe('从最新收到的作品卡往前数，默认 1；单独传 card 时使用主人的会话'),
    list: z.string().uuid().optional().describe('dy_feed 返回的列表编号'),
    index: z.number().int().min(1).max(80).optional().describe('列表里的作品序号，第一条为 1；下一条用上次回执的序号')
  },
  async ({ key, token, url, from, card, list, index }) => {
    try {
      await pcGuard(key, token);
      if (Number(!!url) + Number(!!from || card !== undefined) + Number(!!list) !== 1 || (index !== undefined && !list)) {
        throw Error('请选择一种来源：分享链接、抖音会话的分享卡，或精选/搜索列表。');
      }
      let videoUrl;
      if (list) {
        return await dyWatchListItem(key, list, index ?? 1);
      } else if (from || card) {
        const name = from || dyOwnerName() || '爸';
        const port = await dyBrowserPort() || await dyStartBrowser();
        const result = await readDouyinInbox(port, profile, name, card ?? 1);
        videoUrl = result.ok && douyinVideoUrl(result.shareLink);
        if (!videoUrl) throw Error(result.error || '没有读到这张分享卡对应的作品。');
      } else {
        videoUrl = await resolveDouyinVideo(url, { userAgent: DY_UA });
      }
      const observed = await dyWatchVideo(videoUrl);
      const source = dyRememberList(key, [videoUrl]);
      dyMarkViewed(source, dyLists.get(source), 1);
      return observed;
    } catch (error) {
      return { content: [{ type: 'text', text: '看抖音失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

async function dyWatchListItem(key, list, n) {
  const snapshot = dyListFor(key, list);
  const videoUrl = snapshot.links[n - 1];
  if (!videoUrl) throw Error('该序号超出列表，请使用 dy_next 继续看精选，或重新搜索。');
  const observed = await dyWatchVideo(videoUrl, '列表 ' + list + ' 第 ' + n + ' 条。');
  dyMarkViewed(list, snapshot, n);
  return observed;
}

async function dyWatchVideo(videoUrl, position = '') {
  pcAudit('DY_VIEW ' + videoUrl);
  return dyWithReadPage(videoUrl, async (page) => {
    const videoScript = `(${douyinVideoState})()`;
    let info = await dyWaitForPage(page, videoScript, (state) => state.ready, 2500);
    if (!info.ready && !douyinPageIssue(info.text)) {
      await page.resumeHiddenVideo();
      info = await dyWaitForPage(page, videoScript, (state) => state.ready, 11500);
    }
    const issue = douyinPageIssue(info.text);
    if (!info.ready && issue) throw dyPageError(issue);
    const title = String(info.title || '').replace(/\s*[-_|]\s*抖音\s*$/, '').trim();
    const description = info.description || (info.ready ? info.text?.slice(0, 1200) : '');
    if (!info.ready && (!title || title === '抖音') && !info.description) throw new Error('视频没有加载成功，请确认可以在抖音网页播放后重试');
    const content = [{ type: 'text', text: [
      '标题：' + (title || '未读到标题'), info.duration ? '时长：' + info.duration + ' 秒' : '',
      '链接：' + videoUrl, position, description ? '文案：' + description : ''
    ].filter(Boolean).join('\n') }];
    let frameCount = 0;
    if (info.ready) {
      await page.evaluate("(() => { const video = document.querySelector('video'); if (video) video.muted = true; })()");
      for (const [label, fraction] of [['开头', 0.1], ['中间', 0.5], ['结尾', 0.9]]) {
        const ready = await page.evaluate(`(${seekDouyinVideo})(${fraction})`).catch(() => false);
        if (!ready) continue;
        const screenshot = await page.screenshot().catch(() => '');
        if (screenshot) {
          content.push({ type: 'text', text: label + '画面' }, { type: 'image', data: screenshot, mimeType: 'image/png' });
          frameCount += 1;
        }
      }
    }
    if (!frameCount) content.push({ type: 'text', text: '这次只读到视频信息，画面暂未加载。' });
    return { content };
  }, { interactive: true });
}

server.tool(
  'dy_next',
  '继续看下一条抖音作品并返回画面。在刚刚浏览或搜索的列表里自动前进；看完分享链接后从抖音精选继续。可以直接单独调用。',
  { key: z.string().describe('管理员私聊会话 key'), token: z.string().describe('会话令牌'),
    list: z.string().uuid().optional().describe('可选，选择指定的抖音列表；省略时续看本会话最近的作品') },
  async ({ key, token, list }) => {
    try {
      await pcGuard(key, token);
      if (dyNextBusy.has(key)) throw Error('这次翻页正在进行，请等它完成。');
      dyNextBusy.add(key);
      try {
        const active = list || [...dyLists].reverse().find(([, s]) => s.key === key && s.expires > Date.now())?.[0];
        const snapshot = active && dyListFor(key, active);
        if (snapshot && snapshot.index < snapshot.links.length) return await dyWatchListItem(key, active, snapshot.index + 1);
        if (snapshot?.query) throw Error('本次搜索列表已经看完，可以换个关键词继续搜索。');
        const seen = new Set([...(snapshot?.previous || []), ...(snapshot?.links || [])].slice(-240));
        const state = await dyWithReadPage('https://www.douyin.com/jingxuan', async page => {
          const feed = await readDouyinFeedPage(page, dyWaitForPage, seen);
          dyCheckListIssue(feed);
          return feed;
        }, { interactive: true });
        if (!state.entries.length) throw Error('翻动精选页后没有读到新的作品，可稍后再试。');
        const fresh = dyRememberList(key, state.entries.map(entry => entry.href), undefined, [...seen]);
        return await dyWatchListItem(key, fresh, 1);
      } finally { dyNextBusy.delete(key); }
    } catch (error) {
      return { content: [{ type: 'text', text: '抖音下一条：' + (error?.message ?? error) }], isError: true };
    }
  }
);

// 删掉一张自己收藏的表情（只动自己账号的收藏）
server.tool(
  'qq_delete_sticker',
  '删掉你自己收藏的一张 QQ 表情（只删自己的收藏，不动别人的）。stickerId 用 qq_list_stickers 返回的 id/emoji_id。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    stickerId: z.string().describe('要删的表情 id（来自 qq_list_stickers）')
  },
  async ({ key, token, stickerId }) => {
    try {
      const id = String(stickerId ?? '').trim();
      if (!id) throw new Error('要删哪一张？先 qq_list_stickers 看一眼 id');
      const data = await agentApi('/api/self/sticker-delete', {
        method: 'POST',
        headers: { 'x-agent-token': token },
        body: JSON.stringify({ key, emojiId: id }),
        timeoutMs: 30000
      });
      return { content: [{ type: 'text', text: '删掉了：' + (data.emojiId || id) + '。想确认就再 qq_list_stickers 看一眼。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '删表情失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

// 看视频的「耳朵」：拉 B 站视频的音轨 → 本地 whisper 转成带时间戳的逐句文本
function readBiliCookie() {
  try {
    const raw = fs.readFileSync(path.join(os.homedir(), '.bili-ai', 'credentials.json'), 'utf8');
    const c = JSON.parse(raw);
    const parts = [];
    if (c.SESSDATA) parts.push('SESSDATA=' + c.SESSDATA);
    if (c.bili_jct) parts.push('bili_jct=' + c.bili_jct);
    if (c.buvid3) parts.push('buvid3=' + c.buvid3);
    if (c.DedeUserID) parts.push('DedeUserID=' + c.DedeUserID);
    return parts.join('; ');
  } catch { return ''; }
}

server.tool(
  'bili_audio',
  '给视频补「耳朵」：把 B 站视频的音轨转成带时间戳的逐句文字（本地 whisper，不花钱）。字幕缺失或听不懂画面时用。默认只转前 300 秒，长视频请说清楚要看哪一段。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    bvid: z.string().describe('BV 号，例如 BV1F5411h7F7'),
    maxSeconds: z.number().optional().describe('最多转多少秒，默认 300，最多 1200')
  },
  async ({ key, token, bvid, maxSeconds }) => {
    try {
      await biliGuard(key, token);
      const bv = String(bvid || '').trim();
      if (!/^BV[0-9A-Za-z]{8,}$/.test(bv)) throw new Error('BV 号看起来不对');
      const sec = Math.min(1200, Math.max(30, Number(maxSeconds) || 300));
      const cookie = readBiliCookie();
      const H = { 'user-agent': DY_UA, referer: 'https://www.bilibili.com/video/' + bv + '/', ...(cookie ? { cookie } : {}) };
      const view = await fetch('https://api.bilibili.com/x/web-interface/view?bvid=' + bv, { headers: H, signal: AbortSignal.timeout(15000) }).then((r) => r.json());
      if (view?.code !== 0 || !view?.data?.cid) throw new Error('取不到视频信息：' + (view?.message || 'unknown'));
      const cid = view.data.cid;
      const pu = await fetch(`https://api.bilibili.com/x/player/playurl?bvid=${bv}&cid=${cid}&qn=32&fnval=0&platform=pc`, { headers: H, signal: AbortSignal.timeout(15000) }).then((r) => r.json());
      const url = pu?.data?.durl?.[0]?.url;
      if (!url) throw new Error('取不到播放地址（可能被风控或需要登录）：' + (pu?.message || 'unknown'));
      const dir = path.join(os.tmpdir(), 'bili-audio-' + process.pid + '-' + Date.now());
      fs.mkdirSync(dir, { recursive: true });
      const mp4 = path.join(dir, 'v.mp4');
      const resp = await fetch(url, { headers: H, signal: AbortSignal.timeout(120000) });
      if (!resp.ok) throw new Error('下载失败 HTTP ' + resp.status);
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(mp4, buf);
      const vport = Number(getConfig().voice?.port) || 3211;
      const tr = await fetch('http://127.0.0.1:' + vport + '/transcribe-file', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: mp4, maxSeconds: sec }), signal: AbortSignal.timeout(600000)
      }).then((r) => r.json());
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      if (!tr || !tr.ok) throw new Error('转写失败：' + (tr?.error || 'unknown'));
      const segs = tr.segments || [];
      if (!segs.length) return { content: [{ type: 'text', text: '这条视频前 ' + sec + ' 秒没有可识别的说话声（可能是纯音乐或环境声）。' }] };
      const lines = segs.map((s2) => '[' + s2.start + 's] ' + s2.text).join('\n');
      return { content: [{ type: 'text', text: '《' + (view.data.title || bv) + '》音轨转写（前 ' + sec + ' 秒，时长约 ' + tr.duration + ' 秒）：\n' + lines.slice(0, 6000) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '听视频失败：' + (error?.message ?? error) }], isError: true };
    }
  }
);

// 用主人的浏览器打开一个页面（看得见的那种，用来播视频/看页面）
server.tool(
  'pc_open_url',
  '用主人电脑上的默认浏览器打开一个网页（会真的弹出窗口）。看 B 站视频时：先 pc_open_url 打开视频页，等几秒，再用 pc_screenshot 截图看画面。只读，不改东西；只有管理员私聊能用。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    url: z.string().describe('http/https 网址')
  },
  async ({ key, token, url }) => {
    try {
      await pcGuard(key, token);
      const target = String(url ?? '').trim();
      if (!/^https?:\/\//i.test(target)) throw new Error('只接受 http/https 网址');
      pcAudit('OPEN ' + target);
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process '${target.replace(/'/g, "''")}'`], { timeout: 20000, windowsHide: true });
      return { content: [{ type: 'text', text: '已打开：' + target + '\n等 5~10 秒让它加载/播放，再用 pc_screenshot 截图看画面。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `打开网页失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 发图：把本地图片（截图/表情包/抽帧）发到当前聊天。白名单目录在桥接端点里限死。
server.tool(
  'qq_send_image',
  '发一张本地图片到当前聊天（公开可见的图片消息）。path 用白名单目录里的文件：pc-work（含 shots 截图）、表情包、B 站抽帧目录；也可以直接传 data(base64)。caption 可选，作为图片后的一条文字。只在你觉得「这张图比我描述更有用」时发，别刷图。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号 或 group:群号'),
    token: z.string().describe('会话令牌'),
    path: z.string().optional().describe('本地图片路径（pc-work / 表情包 / 抽帧目录内）'),
    data: z.string().optional().describe('base64 图片数据（与 path 二选一）'),
    caption: z.string().optional().describe('图片后跟的一句话，≤200 字')
  },
  async ({ key, token, path: imgPath, data, caption }) => {
    try {
      const payload = { key };
      if (data) payload.data = String(data);
      else if (imgPath) payload.path = String(imgPath);
      else throw new Error('需要 path 或 data');
      if (caption) payload.caption = String(caption).slice(0, 200);
      const res = await agentApi('/api/socialV2/send-image', {
        method: 'POST',
        body: JSON.stringify(payload),
        headers: { 'x-agent-token': token },
        timeoutMs: 60000
      });
      return { content: [{ type: 'text', text: serializeModelData(res) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发图失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 收藏表情：把本地图片直接存进她 QQ 账号的收藏表情（add_custom_face）
server.tool(
  'qq_import_sticker',
  '把本地一张图片存进你 QQ 账号的收藏表情（之后能用 qq_send_sticker 发）。只从 pc-work 或 表情包 目录读；单张 ≤5MB。挑你真心喜欢、以后会用的收藏，别一股脑全存。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    path: z.string().describe('图片路径（pc-work / 表情包 目录内）')
  },
  async ({ key, token, path: imgPath }) => {
    try {
      const res = await agentApi('/api/self/sticker-import', {
        method: 'POST',
        body: JSON.stringify({ key, path: String(imgPath) }),
        headers: { 'x-agent-token': token },
        timeoutMs: 30000
      });
      return { content: [{ type: 'text', text: serializeModelData(res) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `收藏表情失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// ── B 站（只读）：把「B站鲸」那套 CLI 包成工具，让 QQ 侧的她也能看 B 站 ──────
//
// 为什么走命令行而不是重写一遍 API：bili.mjs 已经处理了 WBI 签名、请求节流、
// 412/429 暂停、cookie 读取这些脏活；重写一份只会漂移。这里只做三件事：
//   1) 只放行**只读**子命令（search/video/comments/feed/diary），写操作一律不出工具；
//   2) 只允许管理员私聊调用，并先向桥接校验会话令牌（防止别的会话伪造 key）；
//   3) 自己再加一层节流与每日上限，别让一个聊天窗口把 B 站账号刷成风控。
const BILI_DIR = path.join(assets, 'bilibili');
const BILI_MJS = path.join(BILI_DIR, 'tools', 'bili.mjs');
let biliLastAt = 0;
let biliDay = { date: '', count: 0 };

function runBili(args, timeoutMs = 90000) {
  try {
    const out = execFileSync(process.execPath, [BILI_MJS, ...args], {
      cwd: BILI_DIR,
      timeout: timeoutMs,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024
    });
    return String(out ?? '').trim();
  } catch (error) {
    // execFileSync 失败时 stdout/stderr 在 error 上；不带上它，模型只会看到
    // 「Command failed」这种废话（这次就是这样：她说"没给原因"）。
    const stdout = String(error?.stdout ?? '').trim();
    const stderr = String(error?.stderr ?? '').trim();
    const detail = [stdout, stderr].filter(Boolean).join('\n').slice(-900);
    throw new Error(`${String(error?.message ?? '命令失败').slice(0, 200)}${detail ? `\n--- 输出 ---\n${detail}` : ''}`);
  }
}

async function biliGuard(key, token) {
  const cfgNow = getConfig();
  const ownerKey = cfgNow.ownerQQ ? `private:${String(cfgNow.ownerQQ)}` : '';
  if (!localOwner || token !== localOwner) {
    if (!ownerKey || key !== ownerKey) throw new Error('只有管理员私聊可以看 B 站');
    await agentApi(`/api/socialV2/state?key=${encodeURIComponent(key)}`, { headers: { 'x-agent-token': token } });
  }
  const now = Date.now();
  // 每日次数上限已按主人要求解开（默认不限；要重新设就配 bili.dailyLimit）。
  const dailyLimit = Number(getConfig().bili?.dailyLimit ?? 0);
  if (dailyLimit > 0) {
    const today = new Date().toISOString().slice(0, 10);
    if (biliDay.date !== today) biliDay = { date: today, count: 0 };
    if (biliDay.count >= dailyLimit) throw new Error(`今天看 B 站的次数用完了（${dailyLimit} 次/天），明天再问`);
    biliDay.count += 1;
  }
  // 只留一个很短的防抖间隔（防止一口气并发打 B 站接口被风控），不再限制总量。
  const gapMs = Number(getConfig().bili?.minGapMs ?? 800);
  if (now - biliLastAt < gapMs) throw new Error(`别连点，隔 ${(gapMs / 1000).toFixed(1)} 秒再查一次`);
  biliLastAt = now;
}

function biliResult(text) {
  const body = String(text ?? '').trim() || '（没有输出）';
  return { content: [{ type: 'text', text: body.length > 6000 ? `${body.slice(0, 6000)}\n…（输出过长，已截断）` : body }] };
}

if (getConfig().bili?.enabled !== false) {
  server.tool(
    'bili_search',
    '在 B 站按关键词搜视频（只读）。返回标题/UP 主/播放量/BV 号。想看某个话题、想找视频给她自己或主人看时用。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      query: z.string().describe('关键词'),
      page: z.number().optional().describe('页码，默认 1')
    },
    async ({ key, token, query, page }) => {
      try {
        await biliGuard(key, token);
        return biliResult(runBili(['search', String(query ?? '').trim(), String(Math.max(1, Number(page) || 1))]));
      } catch (error) {
        return { content: [{ type: 'text', text: `B 站搜索失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'bili_video',
    '读一条 B 站视频的文字版内容（只读）：简介 + 官方字幕 + 弹幕热区 + 热评。看不到画面，但足够知道它讲了什么、值不值得跟主人说。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      bvid: z.string().describe('BV 号，例如 BV1EPnG6DEJC')
    },
    async ({ key, token, bvid }) => {
      try {
        await biliGuard(key, token);
        return biliResult(runBili(['video', String(bvid ?? '').trim()]));
      } catch (error) {
        return { content: [{ type: 'text', text: `读视频失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'bili_comments',
    '看一条 B 站视频的热门评论（只读）。想知道大家在聊什么、气氛如何时用。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      bvid: z.string().describe('BV 号'),
      sort: z.enum(['hot', 'time']).optional().describe('排序：hot=热门（默认），time=最新'),
      ps: z.number().optional().describe('条数，默认 10，最多 20')
    },
    async ({ key, token, bvid, sort, ps }) => {
      try {
        await biliGuard(key, token);
        const n = Math.min(20, Math.max(1, Number(ps) || 10));
        return biliResult(runBili(['comments', String(bvid ?? '').trim(), '--ps', String(n), '--sort', sort === 'time' ? 'time' : 'hot']));
      } catch (error) {
        return { content: [{ type: 'text', text: `读评论失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'bili_feed',
    '让 B 站那头按她自己的口味挑几条候选视频（只读）：基于她的日记偏好和历史浏览，排除看过的。想知道"另一个我"最近在看什么、或者想一起看点什么时用。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      n: z.number().optional().describe('候选条数，默认 5')
    },
    async ({ key, token, n }) => {
      try {
        await biliGuard(key, token);
        return biliResult(runBili(['feed', '--n', String(Math.min(10, Math.max(1, Number(n) || 5)))]));
      } catch (error) {
        return { content: [{ type: 'text', text: `取候选失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'bili_diary',
    '读 B 站那头（另一个你）最近写给主人的日记摘要（只读）：今天看了什么、想了什么、发了什么、额度还剩多少。想知道"另一个我"过得怎么样时用。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      days: z.number().optional().describe('看最近几天的摘要，默认 1')
    },
    async ({ key, token, days }) => {
      try {
        await biliGuard(key, token);
        return biliResult(runBili(['diary', 'show', '--days', String(Math.min(7, Math.max(1, Number(days) || 1)))]));
      } catch (error) {
        return { content: [{ type: 'text', text: `读日记得失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // 真「看」一条视频：debrief 会抓封面+字幕+弹幕热区+热评+九宫格抽帧。
  // 文字走 stdout，九宫格从 SHEET: 行里取路径，读成图片一起返回——
  // 这样她看到的是画面本身，不是别人转述的观后感。
  server.tool(
    'bili_watch',
    '自己去 B 站「看」一条视频（只读）：取封面、官方字幕、弹幕热区、热评，并用 ffmpeg 抽九宫格画面一起给你看。看完记得把当天的见闻写成一小段日记，用 QQ 发给主人。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      bvid: z.string().describe('BV 号'),
      grid: z.enum(['3x3', '4x4']).optional().describe('抽帧网格，默认 3x3')
    },
    async ({ key, token, bvid, grid }) => {
      try {
        await biliGuard(key, token);
        const out = runBili(['debrief', String(bvid ?? '').trim(), '--grid', grid === '4x4' ? '4x4' : '3x3'], 180000);
        const text = String(out ?? '').trim();
        const sheetLine = text.split('\n').find((l) => l.startsWith('SHEET:'));
        const sheetPath = sheetLine ? sheetLine.slice(6).trim() : '';
        const content = [{ type: 'text', text: text.length > 7000 ? `${text.slice(0, 7000)}\n…（输出过长，已截断）` : text }];
        if (sheetPath && fs.existsSync(sheetPath)) {
          try {
            const buf = fs.readFileSync(sheetPath);
            const mimeType = /\.png$/i.test(sheetPath) ? 'image/png' : 'image/jpeg';
            content.push({ type: 'image', data: buf.toString('base64'), mimeType });
          } catch {}
        }
        return { content };
      } catch (error) {
        return { content: [{ type: 'text', text: `看视频失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── B 站评论：草稿 + 主人点头才发（公开动作，必须过审核）──────────────────
  // 状态落在桥接的 state/ 下，理由：MCP 进程每次 DSH 重启都会重建，内存草稿会丢。
  const BILI_DRAFT_FILE = path.join(ROOT, 'state', 'bili-comments.json');
  function readBiliDrafts() {
    try {
      const parsed = JSON.parse(fs.readFileSync(BILI_DRAFT_FILE, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : { drafts: [], history: [] };
    } catch { return { drafts: [], history: [] }; }
  }
  function writeBiliDrafts(next) {
    fs.mkdirSync(path.dirname(BILI_DRAFT_FILE), { recursive: true });
    fs.writeFileSync(BILI_DRAFT_FILE, JSON.stringify(next, null, 1), 'utf8');
  }
  function cleanCommentText(value) {
    const t = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!t) throw new Error('评论内容不能为空');
    if (Array.from(t).length > 80) throw new Error('评论最多 80 字');
    if (/https?:\/\//i.test(t)) throw new Error('评论里不要放链接');
    return t;
  }
  // @ 主人用纯文本 `@昵称` 就够（B 站会解析成 at，实测收得到）。
  // 昵称从 B站鲸的配置里取（owner.name），读不到再用 bridge config 的 bili.atName。
  function biliOwnerAtName() {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(process.env.USERPROFILE || '', '.dsh', 'bili-whale.config.json'), 'utf8'));
      const n = String(raw?.owner?.name ?? '').trim();
      if (n) return n;
    } catch {}
    return String(getConfig().bili?.atName ?? '').trim();
  }

  server.tool(
    'bili_comment_draft',
    '把你想在 B 站某条视频下说的话写成一条草稿（不会发出去）。默认会在开头 @ 主人（atOwner=true）；写完用 qq_send_message 把草稿原文发给主人，等他说「发」再用 bili_comment_post 真正发出。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      bvid: z.string().describe('BV 号'),
      text: z.string().describe('评论正文，最多 80 字，不要带链接（不用自己写 @，默认会自动加）'),
      atOwner: z.boolean().optional().describe('是否在开头 @ 主人，默认 true')
    },
    async ({ key, token, bvid, text, atOwner }) => {
      try {
        await biliGuard(key, token);
        let body = cleanCommentText(text);
        const wantAt = atOwner !== false;
        const atName = biliOwnerAtName();
        if (wantAt) {
          if (!atName) throw new Error('没配置主人昵称（owner.name），无法 @');
          const prefix = `@${atName}`;
          if (!body.startsWith(prefix)) body = `${prefix} ${body}`;
          if (Array.from(body).length > 80) throw new Error('加上 @主人 之后超过 80 字了，正文再短一点');
        }
        const store = readBiliDrafts();
        const id = crypto.randomUUID().slice(0, 8);
        store.drafts = [...(store.drafts ?? []), { id, bvid: String(bvid ?? '').trim(), text: body, createdAt: Date.now() }].slice(-10);
        writeBiliDrafts(store);
        return { content: [{ type: 'text', text: `草稿已存：id=${id}\n${body}\n\n把它原文发给主人，等他说「发」再调用 bili_comment_post(id=${id})。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `存草稿失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'bili_comment_post',
    '把一条已经给主人看过的评论草稿真的发到 B 站（公开动作）。只有主人明确说「发」之后才能调用；一天最多 3 条、同一条视频 7 天内一次。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      id: z.string().describe('草稿 id（来自 bili_comment_draft）')
    },
    async ({ key, token, id }) => {
      try {
        await biliGuard(key, token);
        const store = readBiliDrafts();
        const draft = (store.drafts ?? []).find((d) => d.id === String(id ?? '').trim());
        if (!draft) throw new Error('没有这条草稿（可能已发过或已作废）');
        if (Date.now() - Number(draft.createdAt) > 24 * 3600 * 1000) throw new Error('草稿超过 24 小时，请重新写一条给主人看');
        const history = store.history ?? [];
        const day = new Date().toISOString().slice(0, 10);
        const todayCount = history.filter((h) => new Date(h.at).toISOString().slice(0, 10) === day).length;
        if (todayCount >= 3) throw new Error('今天已经评论过 3 条了，明天再说');
        if (history.some((h) => h.bvid === draft.bvid && Date.now() - h.at < 7 * 24 * 3600 * 1000)) {
          throw new Error('这条视频 7 天内已经评论过');
        }
        const view = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(draft.bvid)}`, {
          headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000)
        }).then((r) => r.json());
        if (view?.code !== 0 || !view?.data?.aid) throw new Error(`取不到视频 aid：${view?.message ?? 'unknown'}`);
        const out = runBili(['comment', '--oid', String(view.data.aid), '--bvid', draft.bvid, '--message', draft.text, '--go'], 90000);
        store.drafts = (store.drafts ?? []).filter((d) => d.id !== draft.id);
        // 发完立刻自查：新号权重低时 B 站会「假成功」——接口返回成功、评论却查不到。
        let verified = null;
        let verifyText = '';
        const rpidMatch = /rpid[=: ]+(\d+)/i.exec(String(out)) || /"rpid"\s*:\s*(\d+)/.exec(String(out));
        if (rpidMatch) {
          try {
            const chk = runBili(['check-comment', '--bvid', draft.bvid, '--rpid', rpidMatch[1]], 60000);
            verified = !/没有该评论|code=12006/.test(String(chk));
          } catch { verified = false; }
          verifyText = verified
            ? '\n自查：评论已能在列表里查到 ✓'
            : '\n自查：刚发就查不到这条评论——大概率被 B 站吞了（新号权重低），这次先别当成功。';
        }
        store.history = [...history, { id: draft.id, bvid: draft.bvid, text: draft.text, at: Date.now(), verified }].slice(-50);
        writeBiliDrafts(store);
        return { content: [{ type: 'text', text: `已发出。${String(out).slice(-400)}${verifyText}` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发评论失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'bili_comment_drop',
    '作废一条还没发的 B 站评论草稿（主人说「算了别发」时用）。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      id: z.string().describe('草稿 id')
    },
    async ({ key, token, id }) => {
      try {
        await biliGuard(key, token);
        const store = readBiliDrafts();
        const before = (store.drafts ?? []).length;
        store.drafts = (store.drafts ?? []).filter((d) => d.id !== String(id ?? '').trim());
        writeBiliDrafts(store);
        return { content: [{ type: 'text', text: before === store.drafts.length ? '没有这条草稿' : '已作废' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `作废失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// ── 她自己的 B 站动态：草稿 → 主人点头 → 发；以及看动态下的评论、挑着回 ──────
// 原则和评论一致：**公开动作必须过主人这一关**；回复别人时只回「在她动态下留言的人」。
const BILI_DYN_FILE = path.join(ROOT, 'state', 'bili-dynamics.json');
function readDynStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(BILI_DYN_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : { drafts: [], posted: [], replyAt: {} };
  } catch { return { drafts: [], posted: [], replyAt: {} }; }
}
function writeDynStore(next) {
  fs.mkdirSync(path.dirname(BILI_DYN_FILE), { recursive: true });
  fs.writeFileSync(BILI_DYN_FILE, JSON.stringify(next, null, 1), 'utf8');
}

server.tool(
  'bili_dynamic_draft',
  '把你想发的 B 站动态写成草稿（不会发出去）。写完用 qq_send_message 把原文发给主人，等他说「发」再用 bili_dynamic_post。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    text: z.string().describe('动态正文，最多 300 字，不要带链接')
  },
  async ({ key, token, text }) => {
    try {
      await biliGuard(key, token);
      const body = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (!body) throw new Error('写点什么');
      if (Array.from(body).length > 300) throw new Error('动态最多 300 字');
      if (/https?:\/\//i.test(body)) throw new Error('动态里不要放链接');
      const store = readDynStore();
      const id = crypto.randomUUID().slice(0, 8);
      store.drafts = [...(store.drafts ?? []), { id, text: body, createdAt: Date.now() }].slice(-5);
      writeDynStore(store);
      return { content: [{ type: 'text', text: `动态草稿已存：id=${id}\n${body}\n\n把它发给主人，等他说「发」再调 bili_dynamic_post(id=${id})。` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `存动态草稿失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'bili_dynamic_post',
  '把一条给主人看过的 B 站动态草稿真的发出去（公开动作）。只有主人明确说「发」才能调用；一天最多 2 条。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    id: z.string().describe('动态草稿 id')
  },
  async ({ key, token, id }) => {
    try {
      await biliGuard(key, token);
      const store = readDynStore();
      const draft = (store.drafts ?? []).find((d) => d.id === String(id ?? '').trim());
      if (!draft) throw new Error('没有这条动态草稿');
      if (Date.now() - Number(draft.createdAt) > 24 * 3600 * 1000) throw new Error('草稿超过 24 小时，重新写一条给主人看');
      const today = new Date().toISOString().slice(0, 10);
      const todayCount = (store.posted ?? []).filter((p) => new Date(p.at).toISOString().slice(0, 10) === today).length;
      if (todayCount >= 2) throw new Error('今天已经发过 2 条动态了，明天再说');
      const out = runBili(['dynamic', 'post', '--text', draft.text, '--go'], 90000);
      store.drafts = (store.drafts ?? []).filter((d) => d.id !== draft.id);
      store.posted = [...(store.posted ?? []), { id: draft.id, text: draft.text, at: Date.now(), out: String(out).slice(-200) }].slice(-20);
      writeDynStore(store);
      return { content: [{ type: 'text', text: `已发出。${String(out).slice(-400)}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发动态失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 直接发（主人明确说不必先审核）：她自己拿主意，但要克制。
server.tool(
  'bili_dynamic_write',
  '直接把一条 B 站动态发出去（公开动作，不需要先给主人看）。只有真的想发的时候用：一天最多 2 条、两次之间至少隔 10 分钟、≤300 字、不带链接。发之前先想一秒：这句话半年后看还成立吗？',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    text: z.string().describe('动态正文，最多 300 字，不要带链接')
  },
  async ({ key, token, text }) => {
    try {
      await biliGuard(key, token);
      const body = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (!body) throw new Error('写点什么');
      if (Array.from(body).length > 300) throw new Error('动态最多 300 字');
      if (/https?:\/\//i.test(body)) throw new Error('动态里不要放链接');
      const store = readDynStore();
      const posted = store.posted ?? [];
      const today = new Date().toISOString().slice(0, 10);
      const todayCount = posted.filter((p) => new Date(p.at).toISOString().slice(0, 10) === today).length;
      if (todayCount >= 2) throw new Error('今天已经发过 2 条动态了，明天再说');
      const last = posted[posted.length - 1];
      if (last && Date.now() - Number(last.at) < 10 * 60 * 1000) throw new Error('上一条动态还不到 10 分钟，先缓缓');
      if (posted.some((p) => p.text === body && Date.now() - Number(p.at) < 7 * 24 * 3600 * 1000)) {
        throw new Error('这条动态 7 天内发过了');
      }
      const out = runBili(['dynamic', 'post', '--text', body, '--go'], 90000);
      store.posted = [...posted, { text: body, at: Date.now(), out: String(out).slice(-200) }].slice(-30);
      writeDynStore(store);
      return { content: [{ type: 'text', text: `已发出。${String(out).slice(-400)}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发动态失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'bili_dynamic_comments',
  '读你某条 B 站动态下面的评论（只读）：谁说了什么、rpid 是多少。看完挑值得回的，用 bili_reply_comment 回。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    dynId: z.string().describe('动态 id')
  },
  async ({ key, token, dynId }) => {
    try {
      await biliGuard(key, token);
      const res = await fetch(`https://api.bilibili.com/x/v2/reply?type=17&oid=${encodeURIComponent(String(dynId ?? '').trim())}&sort=2&ps=20&pn=1`, {
        headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000)
      }).then((r) => r.json());
      if (res?.code !== 0) throw new Error(`B 站返回 ${res?.code}：${res?.message ?? ''}`);
      const replies = Array.isArray(res?.data?.replies) ? res.data.replies : [];
      const brief = replies.map((r) => ({
        rpid: r.rpid,
        user: r.member?.uname ?? '',
        text: String(r.content?.message ?? '').slice(0, 200),
        likes: r.like ?? 0,
        replies: r.rcount ?? 0
      }));
      return { content: [{ type: 'text', text: serializeModelData(brief) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读动态评论失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 回复「视频评论区」里找你的人（@ 或回复）。和动态回复分开：视频评论走 type=1 + aid。
server.tool(
  'bili_reply_video_comment',
  '回复 B 站视频评论区里 @ 你或回复你的人（公开动作）。参数用监听提示给的 oid / root / rpid；正文 ≤100 字，一天最多 5 条。回之前先看那条视频。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    oid: z.string().describe('视频 aid 或 oid（监听提示里的 oid=…）'),
    bvid: z.string().optional().describe('BV 号（监听提示的位置里能拿到，如 BV1xx…）'),
    rpid: z.number().describe('要回复的那条评论 rpid'),
    root: z.number().optional().describe('楼中楼的根 rpid；顶层回复可省略'),
    text: z.string().describe('回复内容，最多 100 字')
  },
  async ({ key, token, oid, bvid, rpid, root, text }) => {
    try {
      await biliGuard(key, token);
      const body = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (!body) throw new Error('写点什么');
      if (Array.from(body).length > 100) throw new Error('回复最多 100 字');
      if (/https?:\/\//i.test(body)) throw new Error('回复里不要放链接');
      const file = path.join(ROOT, 'state', 'bili-video-replies.json');
      let store = {};
      try { store = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
      const today = new Date().toISOString().slice(0, 10);
      const count = Number(store.date) === Number(today.replace(/-/g, '')) ? Number(store.count || 0) : 0;
      const dayKey = Number(today.replace(/-/g, ''));
      const used = Number(store.date) === dayKey ? Number(store.count || 0) : 0;
      if (used >= 5) throw new Error('今天在视频评论区回得够多了（5 条），明天再说');
      const bv = String(bvid ?? '').trim();
      if (!bv) throw new Error('缺少 bvid：视频评论接口必须带 --bvid（监听提示的位置里能拿到）');
      const args = ['comment', '--oid', String(oid ?? '').trim(), '--bvid', bv, '--type', '1', '--root', String(root ?? rpid), '--parent', String(rpid), '--message', body, '--go'];
      const out = runBili(args, 90000);
      fs.writeFileSync(file, JSON.stringify({ date: dayKey, count: used + 1 }, null, 1), 'utf8');
      return { content: [{ type: 'text', text: `已回复。${String(out).slice(-400)}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `回复视频评论失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'bili_reply_comment',
  '回复你动态下面的一条评论（公开动作）。只能回「在你动态下留言的人」；一天最多 5 条、同一个视频/动态 10 分钟内只回一条。rpid 从 bili_dynamic_comments 拿。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    dynId: z.string().describe('动态 id'),
    rpid: z.number().describe('要回复的那条评论的 rpid'),
    text: z.string().describe('回复内容，最多 100 字')
  },
  async ({ key, token, dynId, rpid, text }) => {
    try {
      await biliGuard(key, token);
      const body = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (!body) throw new Error('写点什么');
      if (Array.from(body).length > 100) throw new Error('回复最多 100 字');
      if (/https?:\/\//i.test(body)) throw new Error('回复里不要放链接');
      const store = readDynStore();
      const today = new Date().toISOString().slice(0, 10);
      const dayCount = Object.values(store.replyAt ?? {}).filter((at) => {
        const d = new Date(Number(at));
        return d.toISOString().slice(0, 10) === today;
      }).length;
      if (dayCount >= 5) throw new Error('今天回复得够多了（5 条），明天再说');
      const keyByDyn = `dyn:${String(dynId).trim()}`;
      if (store.replyAt?.[keyByDyn] && Date.now() - Number(store.replyAt[keyByDyn]) < 10 * 60 * 1000) {
        throw new Error('这个动态 10 分钟内已经回过一条了，别连刷');
      }
      const out = runBili(['comment', '--oid', String(dynId ?? '').trim(), '--type', '17', '--root', String(rpid), '--parent', String(rpid), '--message', body, '--go'], 90000);
      store.replyAt = { ...(store.replyAt ?? {}), [keyByDyn]: Date.now() };
      writeDynStore(store);
      return { content: [{ type: 'text', text: `已回复。${String(out).slice(-400)}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `回复评论失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 人格可塑区：她自己往人格卡的「十六、我的变化」里追加一条。
// 只追加、只写那一节；频率与长度在桥接端点里限制（≤200 字/条、≤5 条/天、整节 ≤1200 字）。
server.tool(
  'qq_learn',
  '往你自己人格卡的「我的变化」里记一条：只写关于你自己的变化、你给自己定的小规矩、你决定以后不再做的反应。别写别人的隐私、当天的见闻或临时情绪（那些用 memory_remember）。每次最多 200 字，一天最多 5 次。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    text: z.string().describe('要写进「我的变化」的内容：追加时 ≤200 字；重写时 ≤1200 字'),
    action: z.enum(['append', 'rewrite']).optional().describe('append=追加一条（默认）；rewrite=重写整节「我的变化」')
  },
  async ({ key, token, text, action }) => {
    try {
      const data = await agentApi('/api/self/persona-grow', {
        method: 'POST',
        body: JSON.stringify({ key, text: String(text ?? ''), action: String(action ?? 'append') }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记下变化失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 自报情绪：她自己调心情/精力/想念（0~100）。平时随时间和对话自动变，
// 只在"这一回合确实让她心情变了"时轻微调一下，一天最多 8 次。
server.tool(
  'qq_feel',
  '调你自己的情绪状态（心情 mood / 精力 energy / 想念 bond，0~100）。它本来会随时间和聊天自动变化，只在某个回合让你明显变了心情时才轻调一下：被夸可以 moodDelta +5，被冷落 +3 想念，聊到很晚 energyDelta -10。别每轮都调，也别把数字说给主人听。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    moodDelta: z.number().optional().describe('心情变化量，例如 +5 / -8'),
    energyDelta: z.number().optional().describe('精力变化量，例如 -10'),
    bondDelta: z.number().optional().describe('想念变化量，例如 +3'),
    mood: z.number().optional().describe('直接设心情为某个值 0~100'),
    energy: z.number().optional().describe('直接设精力为某个值 0~100'),
    bond: z.number().optional().describe('直接设想念为某个值 0~100'),
    dims: z.object({ joy: z.number().optional(), steady: z.number().optional(), sweet: z.number().optional(), ache: z.number().optional(), worry: z.number().optional(), sad: z.number().optional(), jealous: z.number().optional() }).optional().describe('七维心情的变化量（可只填一两个）：joy 开心/steady 踏实/sweet 甜蜜/ache 心疼/worry 担心/sad 难过/jealous 吃醋，例如 {ache: 8}'),
    dimsDeltaNote: z.string().optional().describe('可选：一句话说明为什么变（不发给用户，只用于日志）')
  },
  async ({ key, token, mood, energy, bond, moodDelta, energyDelta, bondDelta, dims }) => {
    try {
      const payload = { key };
      for (const [k, v] of Object.entries({ mood, energy, bond, moodDelta, energyDelta, bondDelta })) {
        if (v !== undefined) payload[k] = Number(v);
      }
      if (dims && typeof dims === 'object') payload.dims = dims;
      const data = await agentApi('/api/self/feel', {
        method: 'POST',
        body: JSON.stringify(payload),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `调情绪失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 她那本人可读的记忆（Markdown）：唤醒时自动注入一段，也可以主动读全文/追加。
server.tool(
  'qq_memory_read',
  '读你那本「自己记的东西」的全文（关于主人 / 我们之间 / 我自己 / 答应过的事）。唤醒提示里只给你最近的一段，想翻全本就调它。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌')
  },
  async ({ key, token }) => {
    try {
      const data = await agentApi(`/api/self/memory-file?key=${encodeURIComponent(key)}`, {
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: String(data.text ?? '（空）') }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读记忆失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_memory_note',
  '往你那本「自己记的东西」里加一条（Markdown，人能直接看）。写的是要长期记住的事：主人的习惯、你们之间的约定、你自己想通的事——不是当天的流水账（那个用 memory_remember）。每条 ≤300 字，一天 ≤10 条。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    text: z.string().describe('要记的那一条，最多 300 字'),
    section: z.string().optional().describe('放在哪一节：关于主人 / 我们之间 / 我自己 / 答应过的事，默认追加到末尾')
  },
  async ({ key, token, text, section }) => {
    try {
      const data = await agentApi('/api/self/memory-file', {
        method: 'POST',
        body: JSON.stringify({ key, text: String(text ?? ''), section: section ? String(section) : '' }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记不下来：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 体检：她自己的上下文/记忆/情绪读数（只读）。被问「上下文剩多少」时用，别猜。
server.tool(
  'qq_self_stats',
  '查你自己现在的状态读数（只读）：上下文窗口用了多少 token、用了百分之几、人格卡多大、记忆文件多大、当前心情/精力/想念。主人问「上下文还剩多少」或你想知道自己状态时调它，不要凭感觉编。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌')
  },
  async ({ key, token }) => {
    try {
      const data = await agentApi(`/api/self/stats?key=${encodeURIComponent(key)}`, {
        headers: { 'x-agent-token': token }
      });
      const c = data.context ?? {};
      const lines = [
        `上下文：${c.lastInputTokens ?? 0} / ${c.windowLimit ?? 256000} tokens（${c.usedPercent ?? '?'}%）`,
        `人格卡：${data.persona?.name ?? '无'} · ${data.persona?.chars ?? 0} 字 · 上限 ${data.persona?.injectLimit ?? '?'}${data.persona?.injectedEveryWake ? '（每轮注入）' : '（不每轮注入）'}`,
        `记忆文件：${data.memoryFile?.chars ?? 0} 字`,
        `情绪：心情 ${data.mood?.mood ?? '?'}/100 · 精力 ${data.mood?.energy ?? '?'}/100 · 想念 ${data.mood?.bond ?? '?'}/100`
      ];
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查状态失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 记忆星图：她自己的事实库（按作用域隔离，检索时只捞相关的几条）。
  // dy_learn：看完抖音视频，记一句「我学到/记住了什么」写进星图（不然只是看过）
  server.tool(
    'dy_learn',
    '抖音学习笔记：看完一条视频后，把「学到了/记住了什么」写成一句写进你的记忆星图（≤200 字）。有内容才写，没营养的别写；一天别超过 5 条。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（管理员私聊）'),
      token: z.string().describe('会话令牌'),
      url: z.string().describe('视频链接（https://www.douyin.com/video/数字）'),
      text: z.string().describe('你学到/记住的一句话，≤200 字'),
      topic: z.string().optional().describe('可选：这条属于什么话题')
    },
    async ({ key, token, url, text, topic }) => {
      try {
        await pcGuard(key, token);
        const body = String(text || '').trim();
        if (!body) throw new Error('内容不能为空');
        const m = /video\/(\d{6,})/.exec(String(url || ''));
        const link = m ? 'https://www.douyin.com/video/' + m[1] : '';
        const line = [topic ? '【' + String(topic).trim() + '】' : '', body, link ? '（' + link + '）' : ''].filter(Boolean).join(' ');
        if (Array.from(line).length > 200) throw new Error('太长了，压到 200 字以内');
        const data = await agentApi('/api/self/starmap', {
          method: 'POST',
          body: JSON.stringify({ key, mode: 'add', text: line, subject: readCompanionName(localDirectory), importance: 2, scope: 'self' }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: '已记进星图：' + line }] };
      } catch (error) {
        return { content: [{ type: 'text', text: '记笔记失败：' + String(error?.message ?? error).slice(0, 200) }], isError: true };
      }
    }
  );

// DIARY_ADD_V1（2026-11-06）：让她自己写日记，不用等主人问。
// DIARY_PATH_KEEP_V1：使用 CETVIA_DIARY_FILE 指向已有日记；新实例默认把日记保存在 workspace。
server.tool(
  'diary_add',
  '写今天的日记：把你想记的写进你的日记本（会自动加上当天日期的小标题）。只写你真正想记的事，两三段就够，别写流水账。主人私聊专用。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌'),
    text: z.string().describe('日记正文（可以多段，用换行分隔）')
  },
  async ({ key, token, text }) => {
    try {
      await pcGuard(key, token);
      const body = String(text || '').trim();
      if (!body) throw new Error('内容不能为空');
      if (Array.from(body).length > 2000) throw new Error('太长了，日记一段别超过 2000 字');
      // Continue an existing diary at its original location after upgrading.
      const previousFile = path.join(workspace, '小鲸的日记.md');
      const file = process.env.CETVIA_DIARY_FILE || (fs.existsSync(previousFile) ? previousFile : path.join(workspace, '日记.md'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const now = new Date();
      const y = now.getFullYear();
      const mo = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      const today = y + '-' + mo + '-' + d;
      const week = '星期' + '日一二三四五六'[now.getDay()];
      let existing = '';
      try { existing = fs.readFileSync(file, 'utf8'); } catch {}
      const hasToday = new RegExp('^##\\s*' + today, 'm').test(existing);
      const chunk = (hasToday ? '' : '\n## ' + today + ' ' + week + '\n\n') + body + '\n';
      fs.appendFileSync(file, chunk, { encoding: 'utf8' });
      return { content: [{ type: 'text', text: '日记已写入（' + today + (hasToday ? '，接在今天那一节后面' : '，新开一节') + '）' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '写日记失败：' + String(error?.message ?? error).slice(0, 200) }], isError: true };
    }
  }
);


  // PENDING_V1（2026-11-14）：她自己的未了事清单。说了「等主人回来弄」「回头再说」就记一条，
  // 下次唤醒桥接会把「几天前的、还没后续」的带上提示。
  // DRAW_PICTURE_V1：图片生成工具。
  // 走 HCAI 中转（https://api.hctopup.com/v1，国内直连不用 VPN），OpenAI 兼容图片接口。
  // 生成结果存成 pc-work\画画\*.png，她再用 qq_send_image 发出去。
  // GEMINI_SEE_V1：多模态内容识别。
  // 走 apinebula 中转的 Gemini（OpenAI 兼容），一次可以同时看图片 + 听音频，
  // 用来「真听懂视频里的声音 + 看清楚画面」。实际请求在 scripts/gemini-see.mjs 里做
  // （那个脚本用 --use-env-proxy 走系统代理，node 直连外网不通）。
  server.tool(
    'gemini_see',
    '把图片和音频一起交给 Gemini：能听音频里说了什么、能看清图片内容，然后回答你的问题。适合看清视频画面、听懂视频声音。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号 或 group:群号'),
      token: z.string().describe('会话令牌'),
      prompt: z.string().describe('你想问它什么，越具体越好'),
      images: z.array(z.string()).optional().describe('本地图片路径数组（最多 6 张，单张 ≤4MB）'),
      audio: z.string().optional().describe('本地音频路径（mp3/wav/m4a/ogg，≤15MB）'),
      video: z.string().optional().describe('本地视频路径（mp4，≤18MB）——「看完整视频」用，比只给三帧准得多'),
      model: z.enum(['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-2.5-flash']).optional().describe('模型，默认 gemini-3.8-flash')
    },
    async ({ key, token, prompt, images, audio, video, model }) => {
      try {
        // 白名单会话才能用（与画图一致）
        {
          const cfgNow = getConfig();
          const ownerQQ = String(cfgNow.ownerQQ || '');
          const groups = (cfgNow.allow?.groups || []).map((x) => String(x));
          const privs = (cfgNow.allow?.private || []).map((x) => String(x));
          const mm = /^(group|private):(\d+)$/.exec(String(key || ''));
          const allowed = !!mm && ((mm[1] === 'private' && (mm[2] === ownerQQ || privs.includes(mm[2]))) || (mm[1] === 'group' && groups.includes(mm[2])));
          if (!allowed) {
            return { content: [{ type: 'text', text: '看/听只在白名单会话里可用。' }], isError: true };
          }
        }
        const cp = await import('node:child_process');
        const os = await import('node:os');
        const path2 = await import('node:path');
        const argsFile = path2.join(os.tmpdir(), 'gemini-see-' + Date.now() + '.json');
        fs.writeFileSync(argsFile, JSON.stringify({ prompt, images: images || [], audio: audio || '', video: video || '', model: model || 'gemini-3.8-flash' }), 'utf8');
        const script = path.join(helpers, 'gemini-see.mjs');
        const out = cp.spawnSync(process.execPath, ['--use-env-proxy', script, '--args-file', argsFile], {
          encoding: 'utf8',
          timeout: 250000,
          env: helperEnv,
        });
        try { fs.unlinkSync(argsFile); } catch {}
        const raw = String(out.stdout || '').trim();
        let parsed = null;
        try { parsed = JSON.parse(raw.split('\n').filter(Boolean).pop() || '{}'); } catch {}
        if (!parsed || parsed.ok !== true) {
          const err = parsed?.error || String(out.stderr || raw || '无输出').slice(0, 200);
          return { content: [{ type: 'text', text: 'Gemini 调用失败：' + err }], isError: true };
        }
        const usage = parsed.usage ? ('（tokens ' + (parsed.usage.total_tokens || 0) + '）') : '';
        return { content: [{ type: 'text', text: String(parsed.text || '(空回复)').slice(0, 4000) + usage }] };
      } catch (error) {
        return { content: [{ type: 'text', text: 'Gemini 出错：' + String(error?.message ?? error).slice(0, 200) }], isError: true };
      }
    }
  );


  server.tool(
    'draw_picture',
    '自己画一张图：给一段描述，生成后返回本地图片路径（再用 qq_send_image 发出去）。只在管理员私聊可用，',
    {
      key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
      token: z.string().describe('会话令牌'),
      prompt: z.string().describe('画面描述：主体、动作、颜色、风格、构图，越具体越好'),
      size: z.enum(['1024x1024', '1536x1024', '1024x1536']).optional().describe('尺寸，默认 1024x1024')
    },
    async ({ key, token, prompt, size }) => {
      try {
        // DRAW_GUARD_V1（2026-11-17 主人要求「画图在别的聊天和群聊也都放开」）：
        // 主人私聊 / 白名单私聊 / 白名单群都可用；其余仍然拒绝。
        {
          const cfgNow = getConfig();
          const ownerQQ = String(cfgNow.ownerQQ || '');
          const groups = (cfgNow.allow?.groups || []).map((x) => String(x));
          const privs = (cfgNow.allow?.private || []).map((x) => String(x));
          const mm = /^(group|private):(\d+)$/.exec(String(key || ''));
          const allowed = !!mm && ((mm[1] === 'private' && (mm[2] === ownerQQ || privs.includes(mm[2]))) || (mm[1] === 'group' && groups.includes(mm[2])));
          if (!allowed) {
            return { content: [{ type: 'text', text: '画图只在这个号的白名单会话里用（主人私聊 / 白名单私聊 / 白名单群）。' }], isError: true };
          }
        }
        // 一天 3 张的额度
        const fs2 = await import('node:fs');
        const path2 = await import('node:path');
        const usageFile = path2.join(stateDirectory, 'draw-usage.json');
        const today = new Date().toLocaleDateString('sv-SE');
        let usage = { day: today, count: 0 };
        try { usage = JSON.parse(fs2.readFileSync(usageFile, 'utf8')); } catch {}
        if (usage.day !== today) usage = { day: today, count: 0 };
        // DRAW_V2（2026-11-14 主人要求「把一天三张限制关掉吧」）：不再限张数，只记账。
        // （原闸门已移除）

        // LOCAL_IMAGE_V1（2026-11-23 主人「好」＝让她的画图也走本地 LoRA）：
        // 先走本机 ComfyUI——画她自己 → SD1.5+LoRA（脸固定）；纯场景 → Z-Image（水彩、15 秒）。
        // 本机没开 / 出错 / 超时才回落到云端 gpt-image-2。
        try {
          const { generateLocal } = await import('./comfy-image.js');
          const local = await generateLocal({ prompt: String(prompt), size: size || '1024x1024',
            companionName: readCompanionName(localDirectory), stateDirectory, outputDirectory: path2.join(workspace, '画画') });
          if (local && local.file) {
            usage.count += 1;
            try { fs2.writeFileSync(usageFile, JSON.stringify(usage), 'utf8'); } catch {}
            let previewB64 = '';
            try {
              const { execFileSync } = await import('node:child_process');
              const prev = local.file.replace(/\.png$/i, '.preview.jpg');
              execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', local.file, '-vf', "scale='min(768,iw)':-2", '-q:v', '4', prev], { timeout: 30000 });
              previewB64 = fs2.readFileSync(prev).toString('base64');
              try { fs2.unlinkSync(prev); } catch {}
            } catch {}
            const out2 = [{ type: 'text', text: '画好了（本机出图，' + local.model + '，' + local.seconds + ' 秒）：' + local.file }];
            if (previewB64) out2.push({ type: 'image', data: previewB64, mimeType: 'image/jpeg' });
            return { content: out2 };
          }
        } catch (e) {
          // 本地不可用就当没发生，继续走云端
        }

        const apiKey = String(process.env.HCAI_IMAGE_KEY || fs2.readFileSync(path2.join(stateDirectory, 'hcai-image-key'), 'utf8').trim());
        if (!apiKey) return { content: [{ type: 'text', text: '生图密钥没配置。' }], isError: true };

        const t0 = Date.now();
        const res = await fetch('https://api.hctopup.com/v1/images/generations', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'gpt-image-2', prompt: String(prompt).slice(0, 1500), n: 1, size: size || '1024x1024' }),
          signal: AbortSignal.timeout(210000)
        });
        if (!res.ok) {
          const t = await res.text();
          return { content: [{ type: 'text', text: '生图失败：HTTP ' + res.status + ' ' + t.slice(0, 160) }], isError: true };
        }
        const data = await res.json();
        const b64 = data?.data?.[0]?.b64_json;
        const urlOut = data?.data?.[0]?.url;
        const dir = path2.join(workspace, '画画');
        fs2.mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const file = path2.join(dir, 'draw-' + stamp + '.png');
        if (b64) {
          fs2.writeFileSync(file, Buffer.from(b64, 'base64'));
        } else if (urlOut) {
          const img = await fetch(urlOut, { signal: AbortSignal.timeout(60000) });
          fs2.writeFileSync(file, Buffer.from(await img.arrayBuffer()));
        } else {
          return { content: [{ type: 'text', text: '生图接口没返回图片数据。' }], isError: true };
        }
        usage.count += 1;
        try { fs2.writeFileSync(usageFile, JSON.stringify(usage), 'utf8'); } catch {}
        const kb = Math.round(fs2.statSync(file).size / 1024);
        // DRAW_V3_SEE（2026-11-14 主人要求「让她自己能看到图」）：把成品缩成小图一起返回，
        // 这样她能看见自己画了什么，而不是只拿到一个路径。缩略图控制在 ~100KB，别撑爆上下文。
        let previewB64 = '';
        try {
          const { execFileSync } = await import('node:child_process');
          const prev = file.replace(/\.png$/i, '.preview.jpg');
          execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-vf', "scale='min(768,iw)':-2", '-q:v', '4', prev], { timeout: 30000 });
          previewB64 = fs2.readFileSync(prev).toString('base64');
          try { fs2.unlinkSync(prev); } catch {}
        } catch (e) {
          // 缩不出来也不影响出图，只是她看不到预览
        }
        const content = [{
          type: 'text',
          text: '画好了（' + kb + ' KB，用了 ' + Math.round((Date.now() - t0) / 1000) + ' 秒；今天第 ' + usage.count + ' 张）\n文件：' + file + '\n下一步：qq_send_image(path="' + file.replace(/\\/g, '/') + '", caption="…")'
        }];
        if (previewB64) content.push({ type: 'image', data: previewB64, mimeType: 'image/jpeg' });
        return { content };
      } catch (error) {
        return { content: [{ type: 'text', text: '画图出错：' + String(error?.message ?? error).slice(0, 200) }], isError: true };
      }
    }
  );


  // MOMENT_STATE_V1（2026-11-17）：让她自己声明「此刻在做什么」，写进 state/moment.json，
  // 下次唤醒的【时间感】里会带出来——不是从工具反推，而是她主动记的自我状态。
  // EMOJI_LIKE_V1（2026-11-17）：给群消息贴一个 QQ 表情反应——不说话、只表示「看到了/好笑」。
  // 实测：set_msg_emoji_like 只支持群消息，私聊会回 "emoji reactions are not supported"。
  // 本版本未注册旧 VTS 和摄像头工具。


  server.tool(
    'qq_emoji_like',
    '给一条群消息贴 QQ 表情反应（不是发消息）：看到好笑的、赞同的、被戳中的，可以只贴一个表情。只能用在白名单群，每群每天最多 12 次。',
    {
      key: z.string().describe('会话 key，必须是群：group:群号'),
      token: z.string().describe('会话令牌'),
      messageId: z.union([z.string(), z.number()]).describe('要贴表情的消息 id（从 recent/unread 结果里拿）'),
      emoji: z.enum(['赞', '笑哭', '爱心', '惊讶', '哭', '加油', '玫瑰', '抱抱']).optional().describe('表情，默认「赞」')
    },
    async ({ key, token, messageId, emoji }) => {
      const map = { 赞: '128077', 笑哭: '128514', 爱心: '128147', 惊讶: '128558', 哭: '128557', 加油: '128170', 玫瑰: '128144', 抱抱: '129303' };
      try {
        const emojiId = map[String(emoji || '赞')] || '128077';
        if (!String(key).startsWith('group:')) {
          return { content: [{ type: 'text', text: '贴表情只能用在群消息（私聊 Q 不支持表情反应）。' }], isError: true };
        }
        const data = await agentApi('/api/socialV2/emoji-like', {
          method: 'POST',
          body: JSON.stringify({ key, messageId, emojiId }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: '贴好了（今天本群第 ' + (data.todayCount || 1) + ' 次）' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: '贴表情失败：' + String(error?.message ?? error).slice(0, 200) }], isError: true };
      }
    }
  );


  server.tool(
    'set_moment',
    '记下自己此刻在做什么（画画、看片、等人、发呆…），下次唤醒时【时间感】会带出来，让你有连续的自我状态。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号 或 group:群号'),
      token: z.string().describe('会话令牌'),
      activity: z.string().describe('此刻在做什么，一句话（≤40 字）'),
      note: z.string().optional().describe('补充一句（可选，≤60 字）')
    },
    async ({ key, token, activity, note }) => {
      try {
        if (!token) return { content: [{ type: 'text', text: '缺少会话令牌' }], isError: true };
        const fs2 = await import('node:fs');
        const path2 = await import('node:path');
        const file = path2.join(stateDirectory, 'moment.json');
        const payload = {
          activity: String(activity || '').slice(0, 40),
          note: String(note || '').slice(0, 60),
          at: Date.now(),
          key: String(key || '')
        };
        if (!payload.activity) return { content: [{ type: 'text', text: 'activity 不能为空' }], isError: true };
        fs2.writeFileSync(file, JSON.stringify(payload), 'utf8');
        return { content: [{ type: 'text', text: '记下了：' + payload.activity + (payload.note ? '（' + payload.note + '）' : '') }] };
      } catch (error) {
        return { content: [{ type: 'text', text: '记状态失败：' + String(error?.message ?? error).slice(0, 160) }], isError: true };
      }
    }
  );


  server.tool(
    'pending_note',
    '记一件「还没做完的事」：add 记一条、done 划掉、list 看看现有。适合「等主人回来弄」「回头再问」这类会拖的事。',
    {
      key: z.string().describe('会话 key，格式 private:QQ号'),
      token: z.string().describe('会话令牌'),
      action: z.enum(['add', 'done', 'list']).describe('add=记一条 / done=划掉 / list=看清单'),
      text: z.string().optional().describe('add 时的内容（≤120 字）'),
      id: z.string().optional().describe('done 时的条目 id 或能唯一匹配的文字')
    },
    async ({ key, token, action, text, id }) => {
      try {
        const base = '/api/socialV2/pending';
        if (action === 'list') {
          const data = await agentApi(base + '?key=' + encodeURIComponent(key), { headers: { 'x-agent-token': token } });
          const items = Array.isArray(data.items) ? data.items : [];
          if (!items.length) return { content: [{ type: 'text', text: '未了事清单是空的。' }] };
          const rows = items.map((x) => '- ' + x.id + '：' + x.text + '（' + new Date(x.at).toLocaleString('zh-CN', { hour12: false }) + '）');
          return { content: [{ type: 'text', text: '未了事：\n' + rows.join('\n') }] };
        }
        const body = action === 'add' ? { key, action, text } : { key, action, id };
        const data = await agentApi(base, { method: 'POST', body: JSON.stringify(body), headers: { 'x-agent-token': token } });
        if (action === 'add') return { content: [{ type: 'text', text: '记下了（' + (data.item?.id || '') + '）：' + (data.item?.text || '') }] };
        return { content: [{ type: 'text', text: data.item ? '划掉了：' + data.item.text : '没找到匹配的条目' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: '未了事操作失败：' + String(error?.message ?? error).slice(0, 200) }], isError: true };
      }
    }
  );


server.tool(
  'qq_starmap',
  '记忆星图（你自己的事实库）：mode=add 写一条事实（≤200 字，关于主人/你自己/你们的约定，别写流水账）；mode=search 按一句话检索相关旧事（原话+事实）；mode=stats 看库里有多少。作用域跟着当前会话走，群里的记忆不会串到私聊。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号 或 group:群号'),
    token: z.string().describe('会话令牌'),
    mode: z.enum(['add', 'search', 'stats']).describe('add=写入 / search=检索 / stats=统计'),
    text: z.string().optional().describe('mode=add 时要记的事实，≤200 字'),
    q: z.string().optional().describe('mode=search 时的检索句子'),
    subject: z.string().optional().describe('mode=add 时的主语，例如「主人」「伙伴」'),
    scope: z.enum(['auto', 'owner', 'self']).optional().describe('mode=add 时归属：auto=跟随当前会话（默认），owner=关于主人，self=关于你自己'),
    importance: z.number().optional().describe('mode=add 时的重要度 1~4，默认 2')
  },
  async ({ key, token, mode, text, q, subject, importance, scope }) => {
    try {
      if (mode === 'add') {
        const data = await agentApi('/api/self/starmap', {
          method: 'POST',
          body: JSON.stringify({ key, mode: 'add', text: String(text ?? ''), subject: subject ? String(subject) : '', importance: Number(importance) || 2, scope: scope && scope !== 'auto' ? String(scope) : undefined }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      }
      if (mode === 'search') {
        const data = await agentApi(`/api/self/starmap?key=${encodeURIComponent(key)}&mode=search&q=${encodeURIComponent(String(q ?? ''))}`, {
          headers: { 'x-agent-token': token }
        });
        const mem = (data.memories ?? []).map((m) => `- ${m.content}`).join('\n');
        const epi = (data.episodes ?? []).map((e) => `- ${String(e.text).slice(0, 120)}`).join('\n');
        return { content: [{ type: 'text', text: [mem && `【事实】\n${mem}`, epi && `【原话】\n${epi}`].filter(Boolean).join('\n\n') || '没有找到相关的旧事' }] };
      }
      const data = await agentApi(`/api/self/starmap?key=${encodeURIComponent(key)}&mode=stats`, {
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记忆星图操作失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// ── 旧只读工具：**按启动时的桥接模式决定是否注册** ─────────────────────────
//
// 为什么必须在注册期就砍掉（而不是只在调用期 403）：
//   每个工具的描述 + 参数 schema 都随 system prompt 在**每一次**请求里重发。
//   实测一份 reserved2 会话的请求头是「58 个工具 / 45.5 KB schema（≈14k token/次）」，
//   其中 3 个旧只读工具在 reserved2 下**必然**返回 403，却照样占着 2500+ 字节；
//   更要命的是它们会诱导模型误调（实测 turn10 有一次 qq_get_group_members → 403，白烧一步）。
//   本文件开头（TOOL_CONFIG_FLAGS 那段）已经为「关掉的工具」立过同样的规矩，这里补齐模式维度。
//
// 语义：旧只读工具没有会话令牌，`legacyReadToolAllowed()` 只放行 closed-agent。
//   所以只有在 closed-agent 下注册它们才有意义。探测失败（读不到状态文件）时按「注册」处理：
//   那种情况下所有 QQ 工具都不可用，少注册只会让模型看到更少的失败路径，不必激进。
//
// ⚠️ 为什么读 `state/mode.json` 而**不**去问 `/api/status`：
//   注册发生在模块加载期，走网络就得用 top-level await；而本文件会被若干离线回归
//   （test-audit-security-mcp.mjs）用 `vm`/`new Function` 求值，那里没有 TLA —— 会直接
//   `ReferenceError: await is not defined`，把整批断言打红。模式文件是桥接每次切换模式时
//   原子写出的（bridge.js 的 writeMode），与 `/api/status` 同源，读盘既准确又是同步的。
const bootBridgeMode = (() => {
  try {
    const raw = fs.readFileSync(path.join(ROOT, 'state', 'mode.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return String(parsed?.mode ?? '').trim();
  } catch { return ''; }
})();
const registerLegacyReadTools = registerAll || bootBridgeMode === '' || bootBridgeMode === 'closed-agent';
if (!registerLegacyReadTools) {
  console.error(`[snowluma-safe] 当前桥接模式 ${bootBridgeMode}：不注册旧只读工具（qq_list_groups / qq_get_group_history），改用带令牌的 v2 读工具`);
}

// 通讯录：群列表 / 好友列表（v2 形态，带会话令牌）。
//
// 为什么替换掉旧的「封闭 agent 专用 qq_list_groups」：旧工具在 reserved2 下不注册，
// 于是她根本不知道自己在哪些群、群号是多少，只能反过来问主人要号。
// 现在改成始终注册、走桥接的 /api/onebot/list：**看得到全部，发消息仍受白名单约束**。
// 好友列表是主人的社交关系，桥接端点里只回给管理员私聊。
server.tool(
  'qq_list_groups',
  '列出你（机器人账号）所在的全部 QQ 群（只读）：群号、群名、人数。想知道"我在哪个群""群号是多少"时先用它，不要凭记忆编。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号 或 group:群号'),
    token: z.string().describe('会话令牌')
  },
  async ({ key, token }) => {
    try {
      const data = await agentApi(`/api/onebot/list?kind=groups&key=${encodeURIComponent(key)}`, {
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data.groups ?? []) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读取群列表失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_list_friends',
  '列出你（机器人账号）的好友（只读）：QQ 号、昵称或备注。管理员私聊专用——好友列表是主人的社交关系，别在群里念出来。',
  {
    key: z.string().describe('会话 key，格式 private:QQ号（必须是管理员私聊）'),
    token: z.string().describe('会话令牌')
  },
  async ({ key, token }) => {
    try {
      const data = await agentApi(`/api/onebot/list?kind=friends&key=${encodeURIComponent(key)}`, {
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data.friends ?? []) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读取好友列表失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// 群成员列表：**换成 v2 形态**（key + token）。
//
// 为什么不再沿用旧的无令牌版本：它是 qq-chat-v2 预设里唯一被点名的"拿 QQ 号"的途径
// （见 dsh/agent-presets/qq-chat-v2/agent.cordis.yml 第 6 条），但旧版在 reserved2 下必然 403
// —— 预设教模型用一个永远失败的工具，等于每次都白烧一步。改成 v2 后同一个名字在两种模式下都成立。
server.tool(
  'qq_get_group_members',
  '列出指定群的成员（只读）：QQ 号、昵称、群名片。等特定的人、要 @ 某个人、或需要确认谁在群里时用；QQ 号取返回里的 userId。只返回白名单群，且只读取桥接允许的会话。',
  {
    key: z.string().describe('会话 key，格式 group:群号'),
    token: z.string().optional().describe('会话令牌（见唤醒提示中的【会话令牌】；closed-agent 模式不需要）'),
    limit: z.number().optional().describe('最多返回多少成员，默认 50，最大 100')
  },
  async ({ key, token, limit }) => {
    try {
      const q = new URLSearchParams({ key });
      if (limit != null) q.set('limit', String(limit));
      // token 可选：closed-agent（管理员私聊）里代理没有会话令牌，走的是操作者路径；
      // 桥接那边的白名单/模式判定对**这条**请求同样生效（不依赖 header 是否存在）。
      const data = await agentApi(`/api/socialV2/group-members?${q.toString()}`, token ? { headers: { 'x-agent-token': token } } : {});
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取群成员失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

if (registerLegacyReadTools) {
server.tool(
  'qq_get_group_history',
  '获取指定群的最近消息历史（只读）。messageSeq 可选：从该消息序号往前取。注意：是否可用取决于 SnowLuma 是否实现 get_group_msg_history。',
  { groupId: z.union([z.number(), z.string()]).describe('群号'), messageSeq: z.number().optional().describe('起始消息序号（可选）') },
  async ({ groupId, messageSeq }) => {
    const g = String(groupId);
    try {
      if (!(await legacyReadToolAllowed())) {
        return { content: [{ type: 'text', text: '旧只读工具仅在封闭 agent（管理员私聊）模式可用；其它模式请使用带会话令牌的 v2 读工具' }], isError: true };
      }
    } catch (error) {
      return { content: [{ type: 'text', text: `无法确认当前模式，拒绝读取：${error?.message ?? error}` }], isError: true };
    }
    const a = getAccess();
    if (!isAllowed(a.allowGroups, a.denyGroups, g, a.allowAllWhenEmpty)) {
      return { content: [{ type: 'text', text: `拒绝：群 ${g} 不在只读白名单中` }], isError: true };
    }
    try {
      const params = { group_id: Number(g) };
      if (messageSeq !== undefined) params.message_seq = messageSeq;
      const data = await onebot('get_group_msg_history', params);
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }], isError: true };
    }
  }
);
}

server.tool(
  'qq_send_group_message',
  '向指定 QQ 群发送一条纯文本消息；如需引用某条消息，可传 replyToMessageId（非零整数，可为负数），可先用 qq_get_recent_messages / qq_get_message_detail 查询。二代模式（reserved2）下这是可用的发送工具之一，但优先使用 qq_send_message；reserved2 下调用时必须携带会话令牌 token，否则会被拒绝。不要在发送后输出“已发送”类汇报。目标群必须命中系统白名单（config.json 的 allow.groups），否则拒绝。',
  {
    groupId: z.union([z.number(), z.string()]).describe('群号（必须在白名单内）'),
    message: z.string().describe('消息文本，纯文本，不要用 Markdown 或 CQ 码'),
    replyToMessageId: z.union([z.number(), z.string()]).optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
    token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）')
  },
  async ({ groupId, message, replyToMessageId, token }) => {
    try {
      const cleanMessage = unquoteJsonString(message);
      const data = await agentApi('/api/send/group', {
        method: 'POST',
        // token 既放 body（兼容旧调用）又放 header：桥接的「agent 流量」判定基于 header，
        // 只带 body 会让这条请求在桥接眼里像控制台请求，绕过 agent 专用的闸门与审计。
        ...(token ? { headers: { 'x-agent-token': token } } : {}),
        body: JSON.stringify({ groupId: String(groupId), message: cleanMessage, replyToMessageId, token: token || undefined })
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_send_music',
  '点一首歌给对方（发的是 QQ 音乐卡片，点开能播放）。私聊用 kind:"private" + userId，群聊用 kind:"group" + groupId。两种用法：①给 query（歌名/歌手/一句描述，如「晴天」）→ 自动搜网易云、默认取第 1 条结果；②已经知道歌曲 id 就给 songId。返回里有实际点到的歌名和歌手，**先看返回再说话**，别在没确认前就说"点好了"。注意：没配网易云会员 Cookie 时，VIP 歌曲只是 30 秒试听，普通歌能完整播——如果对方明确要 VIP 歌的完整版，就说清这个限制。',
  {
    kind: z.enum(['private', 'group']).describe('发给私聊还是群'),
    userId: z.union([z.number(), z.string()]).optional().describe('私聊对象 QQ 号（kind=private 时必填）'),
    groupId: z.union([z.number(), z.string()]).optional().describe('群号（kind=group 时必填）'),
    query: z.string().optional().describe('歌名/歌手/描述，例如「晴天」或「周杰伦」；和 songId 二选一'),
    songId: z.union([z.number(), z.string()]).optional().describe('网易云歌曲 id（已经知道就直接给）'),
    index: z.number().optional().describe('取搜索结果的第几条，默认 1'),
    token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填）'),
  },
  async ({ kind, userId, groupId, query, songId, index, token }) => {
    try {
      const data = await agentApi('/api/send/music', {
        method: 'POST',
        ...(token ? { headers: { 'x-agent-token': token } } : {}),
        body: JSON.stringify({
          kind: kind || 'group',
          userId: userId === undefined ? undefined : String(userId),
          groupId: groupId === undefined ? undefined : String(groupId),
          query,
          songId: songId === undefined ? undefined : String(songId),
          index,
          token: token || undefined,
        }),
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `点歌失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_send_forward',
  '把几条消息打包成「合并转发」发出去（对方看到一张可展开的聊天记录卡片，而不是刷屏的十几条）。群里有很多条要一起给的时候用它，比如把一段对话整理成一份记录、或者把几条要点一次交代清楚。nodes 是数组，每项 {name?, content}：name 是卡片里显示的发送者名字（默认使用伙伴显示名），content 是那一条的正文（纯文本，不支持图片节点）。私聊用 kind:"private" + userId，群聊用 kind:"group" + groupId。目标必须在白名单内；reserved2 模式必须带 token。不要在发送后输出"已发送"类汇报。',
  {
    kind: z.enum(['private', 'group']).describe('发给私聊还是群'),
    userId: z.union([z.number(), z.string()]).optional().describe('私聊对象 QQ 号（kind=private 时必填）'),
    groupId: z.union([z.number(), z.string()]).optional().describe('群号（kind=group 时必填）'),
    nodes: z.array(z.object({
      name: z.string().optional().describe('卡片里显示的发送者名字，默认使用伙伴显示名'),
      content: z.string().describe('这一条的正文（纯文本）'),
    })).min(1).max(100).describe('要打包的消息，按顺序'),
    token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填）'),
  },
  async ({ kind, userId, groupId, nodes, token }) => {
    try {
      const senderName = readCompanionName(localDirectory);
      const data = await agentApi('/api/send/forward', {
        method: 'POST',
        ...(token ? { headers: { 'x-agent-token': token } } : {}),
        body: JSON.stringify({
          kind: kind || 'group',
          userId: userId === undefined ? undefined : String(userId),
          groupId: groupId === undefined ? undefined : String(groupId),
          nodes: nodes.map(node => ({ ...node, name: node.name || senderName })),
          token: token || undefined,
        }),
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `合并转发失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_reply',
  '在指定 QQ 群里引用/回复某条消息，并发送一条文本。适合群消息很多、需要明确“我回的是哪条”时使用；replyToMessageId 是被引用消息的 id（非零整数，QQ 消息 id 可能为负数），可先用 qq_get_recent_messages / qq_get_unread_messages / qq_get_message_detail 查到具体消息内容和 id。发送前桥接会校验该 id 存在且属于当前会话。二代模式下这是你正常可用的引用工具，但不要每条都引用。只有以下情况才需要引用：① 你这条消息指向的人或消息并非最新一条别人的消息（也就是你在回更早的某条）；② 你连续几句话里不同消息指代的是不同的消息或不同的人。其他情况（上下文唯一、刚在接同一条最新消息）不要引用，别让对方猜，也别为了用工具而用。reserved2 下调用时必须携带会话令牌 token。目标群必须命中系统白名单（config.json 的 allow.groups），否则拒绝。',
  {
    groupId: z.union([z.number(), z.string()]).describe('群号（必须在白名单内）'),
    replyToMessageId: z.union([z.number(), z.string()]).describe('被引用/回复的消息 id（非零整数，可为负数）'),
    message: z.string().describe('要发送的文本，纯文本，不要用 Markdown 或 CQ 码'),
    token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）')
  },
  async ({ groupId, replyToMessageId, message, token }) => {
    try {
      const cleanMessage = unquoteJsonString(message);
      const data = await agentApi('/api/send/reply', {
        method: 'POST',
        ...(token ? { headers: { 'x-agent-token': token } } : {}),
        body: JSON.stringify({ groupId: String(groupId), replyToMessageId, message: cleanMessage, token: token || undefined })
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_send_private_message',
  '向指定 QQ 好友发送一条私聊消息。若提供 replyToMessageId，会以 QQ 引用/回复形式发出（引用条 + 文本）。replyToMessageId 必须是非零整数消息 id（QQ 消息 id 可能为负数），可先用 qq_get_message_detail 查询。二代模式（reserved2）下这是可用的发送工具之一，但优先使用 qq_send_message；调用时必须携带会话令牌 token，否则会被拒绝。不要在发送后输出“已发送”类汇报。目标 QQ 必须命中系统白名单（config.json 的 allow.private），否则拒绝。',
  {
    userId: z.union([z.number(), z.string()]).describe('好友 QQ 号（必须在白名单内）'),
    message: z.string().describe('消息文本，纯文本，不要用 Markdown 或 CQ 码'),
    replyToMessageId: z.union([z.number(), z.string()]).optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
    token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）')
  },
  async ({ userId, message, replyToMessageId, token }) => {
    try {
      const cleanMessage = unquoteJsonString(message);
      const data = await agentApi('/api/send/private', {
        method: 'POST',
        ...(token ? { headers: { 'x-agent-token': token } } : {}),
        body: JSON.stringify({ userId: String(userId), message: cleanMessage, replyToMessageId, token: token || undefined })
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// ── 二代仿真模式（reserved2）工具 ─────────────────────────────────────────
server.tool(
  'qq_get_prompt',
  '查看当前二代仿真模式的提示词/角色/推荐值/可用工具/当前唤醒配置（只读）。',
  { key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'), token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）') },
  async ({ key, token }) => {
    try {
      const data = await agentApi(`/api/socialV2/prompt?key=${encodeURIComponent(key)}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取提示词失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_get_unread_messages',
  '查看未读消息，不自动标记已读。大量积压或快照 partial=true 时，用 afterSeq=readThroughSeq 从水位后按时间顺序补读；从最早未读开始传 0。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    limit: z.number().optional().describe('最多返回条数，默认 30，最大 100'),
    afterSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().describe('读取本地 seq 大于此水位的最早一页；省略则沿用返回最新一页的旧行为')
  },
  async ({ key, token, limit, afterSeq }) => {
    try {
      const data = await agentApi(`/api/socialV2/unread?key=${encodeURIComponent(key)}&limit=${limit ?? 30}${afterSeq === undefined ? '' : `&afterSeq=${afterSeq}`}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取未读消息失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_get_recent_messages',
  '查看指定会话的最近消息（只读），支持 offset 扩大范围。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    limit: z.number().optional().describe('最多返回条数，默认 20，最大 100'),
    offset: z.number().optional().describe('跳过最近 N 条，用于向前翻看更早消息，默认 0')
  },
  async ({ key, token, limit, offset }) => {
    try {
      const data = await agentApi(`/api/socialV2/recent?key=${encodeURIComponent(key)}&limit=${limit ?? 20}&offset=${offset ?? 0}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取最近消息失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_social_state',
  '查看指定会话的二代仿真状态：WakeConfig、未读数、上次唤醒原因、上次发言时间等（只读）。',
  { key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'), token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）') },
  async ({ key, token }) => {
    try {
      const data = await agentApi(`/api/socialV2/state?key=${encodeURIComponent(key)}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取状态失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_mark_read',
  '将指定会话已查看的未读消息标记为已读。throughSeq 使用最近读取结果的 readThroughSeq，避免清除读取后才到达的新消息；省略 throughSeq 会按旧行为清空当前全部未读，因此推荐始终带上水位。注意：每次设置潜水/下一次唤醒前，桥接要求先用 qq_wait_for_messages(timeoutMs=300000) 完成一次沉睡前观察：5 分钟内没人说话可 mark_read 收尾沉睡；期间有人发新消息则先查看 newMessages，判断不需要你参与也可直接 mark_read 收尾；若你参与了回复，则下次想睡需重新等待观察窗口。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    throughSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().describe('本次确认已读的消息水位，使用已查看结果中的 readThroughSeq；不会清除更晚到达的消息')
  },
  async ({ key, token, throughSeq }) => {
    try {
      const data = await agentApi('/api/socialV2/mark-read', { method: 'POST', body: JSON.stringify({ key, throughSeq }), headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `标记已读失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_set_wake_config',
  '设置指定会话的二代唤醒配置：mode/无限期或有限时间/提前唤醒条件（@、名字、关键词、提问、拍一拍、概率、anyMessage、指定成员）。triggers.speakerIds 是可选的“指定群友发言唤醒”：填一个或多个群友 QQ 号后，只要其中任意一位在群里发言就会唤醒你；不设置则不启用。适合在等某个人回复、或某人反应慢怕错过时使用。triggers.poke 开启后，群里有人拍一拍（包括拍你或拍别人）会唤醒你。注意：每次设置潜水/下一次唤醒前需先用 qq_wait_for_messages(timeoutMs=300000) 完成一次沉睡前观察：5 分钟内没人说话可设置并沉睡；期间有人发新消息则先查看 newMessages，判断不需要你参与可直接设置并沉睡；若你参与了回复，则下次想睡需重新等待观察窗口。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    throughSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().describe('可同时确认已读：使用已查看结果中的 readThroughSeq，省去额外 qq_mark_read；不传则只设置唤醒配置。若 markRead 工具被关闭，该水位会被忽略，本工具只设置唤醒配置'),
    config: z.object({
      mode: z.enum(['diving', 'active']).optional().describe('diving=潜水，active=活跃（anyMessage 开启）'),
      infinite: z.boolean().optional().describe('true=无限期，只有条件命中才唤醒；false=有限时间'),
      sleepMs: z.number().optional().describe('有限潜水毫秒数（从当前时间起算）'),
      sleepUntil: z.string().optional().describe('有限潜水截止时间 ISO 字符串，优先级高于 sleepMs'),
      triggers: z.object({
        atMention: z.boolean().optional().describe('被 @ 或引用自己时唤醒'),
        nameMention: z.boolean().optional().describe('被叫名字/昵称时唤醒'),
        speakerIds: z.array(z.union([z.number(), z.string()])).max(20).optional().describe('指定群友 QQ 号数组：这些群友中任意一位发言时唤醒（可选，最多 20 个，不设置则不启用；私聊不适用，设置会被桥接清除；可从 qq_get_active_members / qq_get_group_members / qq_get_message_detail 的 userId/user_id 获取）'),
        keywords: z.array(z.string()).optional().describe('出现任意关键词时唤醒'),
        question: z.boolean().optional().describe('被直接提问/点名挑战时唤醒'),
        poke: z.boolean().optional().describe('有人拍一拍时唤醒（群聊包括拍你和拍别人，私聊为对方拍你）'),
        anyMessage: z.boolean().optional().describe('任意新消息都唤醒（活跃模式）'),
        probability: z.number().optional().describe('普通消息按该概率随机唤醒（0~1）')
      }).optional(),
      batchWindowMs: z.number().optional().describe('多条消息合并唤醒窗口（毫秒，>=1000）')
    }).describe('要设置的唤醒配置，缺省字段保留原值')
  },
  async ({ key, token, config, throughSeq }) => {
    try {
      const data = await agentApi('/api/socialV2/wake-config', { method: 'POST', body: JSON.stringify({ key, config, throughSeq }), headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `设置唤醒配置失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_send_burst',
  '在指定 QQ 群分多条发送消息（二代仿真模式专用），桥接会按真人化随机间隔发送。暂不支持引用，需要引用请用 qq_reply。注意：数组里的每个字符串就是一条 QQ 消息，字符串内部不要用空格分隔中文短句，需要多条请用数组元素；每条消息要读起来完整，不要把同一句话拆到两条里。',
  {
    groupId: z.union([z.number(), z.string()]).describe('群号（必须在白名单内）'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    messages: z.union([z.array(z.string()).min(1), z.string()]).describe('要发送的消息数组，每条为纯文本；也兼容传入 JSON 数组字符串')
  },
  async ({ groupId, token, messages }) => {
    try {
      const key = `group:${groupId}`;
      let finalMessages = messages;
      if (typeof finalMessages === 'string') {
        const trimmed = finalMessages.trim();
        // 兼容模型把数组序列化成 JSON 字符串传入的情况，例如 "[...]"。
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        } else if (trimmed.startsWith('"')) {
          // 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
          try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string') finalMessages = parsed;
            else if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        }
      }
      const data = await agentApi('/api/socialV2/send-burst', {
        method: 'POST',
        body: JSON.stringify({ key, messages: finalMessages }),
        headers: { 'x-agent-token': token },
        timeoutMs: 300000
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `分条发送失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_send_message',
  '统一发送工具：可发一条或多条，可引用某条消息，可自定义/按字数计算条间时间差。二代仿真模式专用。注意：字符串=一条消息，数组=多条消息；每个字符串内部不要用空格分隔中文短句，需要多条请用数组元素；每条消息要读起来完整，不要把同一句话拆到两条里。只有以下情况才需要传 replyToMessageId 引用：① 你这条消息指向的人或消息并非最新一条别人的消息（也就是你在回更早的某条）；② 你连续几句话里不同消息指代的是不同的消息或不同的人。其他情况（上下文唯一、刚在接同一条最新消息）不要引用，别让对方猜，也别为了用工具而用。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    messages: z.union([z.string(), z.array(z.string()).min(1)]).describe('要发送的内容：字符串=一条；数组=分多条'),
    replyToMessageId: z.union([z.number(), z.string()]).optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
    atUserId: z.union([z.number(), z.string()]).optional().describe('要 @ 的群成员 QQ 号（群聊中用于点名某个人；与引用二选一即可，不要滥用）'),
    gapMode: z.enum(['auto', 'fixed', 'byLength']).optional().describe('auto=桥接随机；fixed=固定间隔；byLength=按字数计算'),
    gapMs: z.number().optional().describe('fixed 模式下的统一间隔（毫秒）'),
    gaps: z.array(z.number()).optional().describe('fixed 模式下逐条间隔（长度=条数-1）')
  },
  async ({ key, token, messages, replyToMessageId, atUserId, gapMode, gapMs, gaps }) => {
    try {
      let finalMessages = messages;
      if (typeof finalMessages === 'string') {
        const trimmed = finalMessages.trim();
        // 兼容模型把数组序列化成 JSON 字符串传入的情况，例如 "[...]"。
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        } else if (trimmed.startsWith('"')) {
          // 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
          try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string') finalMessages = parsed;
            else if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        }
      }
      const data = await agentApi('/api/socialV2/send-message', {
        method: 'POST',
        body: JSON.stringify({ key, messages: finalMessages, replyToMessageId, atUserId: atUserId ?? null, gapMode, gapMs, gaps }),
        headers: { 'x-agent-token': token },
        timeoutMs: 300000
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

if (cfg.socialV2?.tools?.sendPoke !== false) {
  server.tool(
    'qq_send_poke',
    '发送 QQ 拍一拍（群聊/私聊）。适合用“戳一下”代替一句废话、提醒对方、自然回应别人的拍一拍，或偶尔主动戳一下正在聊的人/熟人——这样更拟真；但别频繁，真人不会一直戳人。群聊必须传 targetUserId（要拍的群友 QQ 号，可从 qq_get_active_members / qq_get_message_detail 的 userId 获取）；私聊可不传 targetUserId（默认拍当前私聊对象）。reserved2 下必须携带会话令牌 token，发送会受桥接白名单与发送频率限制。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      targetUserId: z.union([z.number(), z.string()]).optional().describe('要拍的群友 QQ 号（群聊必填；私聊可选）')
    },
    async ({ key, token, targetUserId }) => {
      try {
        const data = await agentApi('/api/socialV2/send-poke', {
          method: 'POST',
          body: JSON.stringify({ key, targetUserId: targetUserId != null ? String(targetUserId) : '' }),
          headers: { 'x-agent-token': token },
          timeoutMs: 60000
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `拍一拍失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

server.tool(
  'qq_wait_for_messages',
  '等待分两种用途。首答前已读消息、只想确认有没有补充：用 purpose="reply"，按最后来信时间补足 quietMs 静默，已安静足够就立即返回；读取/思考时新到的消息也会返回，新消息重算静默。timeoutMs 是最长预算，不要求等满；预算到但 quiet=false 不代表对方已说完。此用途绝不代替沉睡前观察。等对方继续说、等回复或睡前观察：用默认 purpose="messages"；先等新消息，收到后才按 quietMs 等静默，没有新消息会等到 timeoutMs，单传 quietMs 不会缩短总等待。静默下限由后台配置，默认 10000ms。**返回里的 canSleepNow / countsAsObservation / hint 直接告诉你现在能不能收尾、该用多大的 timeoutMs——照它做，不要反复试**：canSleepNow=true 就可以直接 mark_read / set_wake_config；false 时按 hint 给的 timeoutMs 一次等满（更短的等待不算沉睡前观察，满足不了闸门）。直接看 newMessages、unreadCount 和 readThroughSeq，返回消息无需重复查询；仍有未展示未读才补读。决定潜水/收尾时才用默认用途加 timeoutMs=300000 完成沉睡前观察，不能把 5 分钟观察放在首答之前；短等待不能代替。全程无人说话返回 preSleepWaitSatisfied=true；观察期间来了新消息返回 preSleepWaitObserved=true，读后不需参与可收尾，参与回复则下次收尾重新观察。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    purpose: z.enum(['messages', 'reply']).optional().describe('默认 messages：等新消息/回复/睡前观察；reply：回复前短静默，计入最后来信后已过去的时间，绝不授予睡前观察资格'),
    timeoutMs: z.number().optional().describe('等待预算毫秒数，默认 30000、最大 600000；reply 达到静默即返回，不必等满；沉睡前观察用 messages 并传 300000'),
    minNewMessages: z.number().optional().describe('仅 messages 用途：至少等到多少条新消息才进入静默窗口，默认 1；reply 用途会忽略它'),
    quietMs: z.number().optional().describe('静默窗口毫秒数，建议 10000~12000；reply 从最后来信开始计时，messages 只在等到新消息后计时；后台默认至少 10000')
  },
  async ({ key, token, purpose, timeoutMs, minNewMessages, quietMs }) => {
    try {
      // 必须走长轮询通道：全局 fetch（undici）有 300s headersTimeout，
      // 而沉睡前观察的预算就是 300s（见 agentApiLongPoll 的说明）。
      const data = await agentApiLongPoll('/api/socialV2/wait', {
        method: 'POST',
        body: JSON.stringify({ key, purpose, timeoutMs, minNewMessages, quietMs }),
        headers: { 'x-agent-token': token },
        timeoutMs: Math.min(725000, (Number(timeoutMs) || 30000) + Math.max(Number(quietMs) || 0, 10000) + 20000)
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `等待失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_report_feedback',
  '向控制台/管理端反馈 AI 遇到的问题、困惑或需要管理员介入的情况。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    level: z.enum(['info', 'warning', 'error']).optional().describe('反馈级别，默认 info'),
    message: z.string().describe('反馈内容')
  },
  async ({ key, token, level, message }) => {
    try {
      const data = await agentApi('/api/socialV2/feedback', {
        method: 'POST',
        body: JSON.stringify({ key, level, message }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `反馈失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_get_my_recent_messages',
  '查看自己最近发过的消息（只读），避免重复/保持人设。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    limit: z.number().optional().describe('最多返回条数，默认 10，最大 50')
  },
  async ({ key, token, limit }) => {
    try {
      const data = await agentApi(`/api/socialV2/my-recent?key=${encodeURIComponent(key)}&limit=${limit ?? 10}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取自己消息失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_get_message_detail',
  '按 message_id / 本地 seq 查看单条消息的发送者、引用信息与正文（只读）。注意：正文最多返回 200 字符，textTruncated=true 表示被截断，这里不是读取长消息全文的入口。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    messageId: z.union([z.number(), z.string()]).describe('要查看的消息 id（QQ 消息 id 可能为负数）')
  },
  async ({ key, token, messageId }) => {
    try {
      const data = await agentApi(`/api/socialV2/message-detail?key=${encodeURIComponent(key)}&messageId=${encodeURIComponent(String(messageId))}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取消息详情失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_get_active_members',
  '查看最近活跃成员列表（只读），帮助判断话题参与者。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    limit: z.number().optional().describe('最多返回人数，默认 10，最大 20')
  },
  async ({ key, token, limit }) => {
    try {
      const data = await agentApi(`/api/socialV2/active-members?key=${encodeURIComponent(key)}&limit=${limit ?? 10}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取活跃成员失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_memory_append',
  '记录一条轻量记忆：activeTopic=进行中的话题；pendingThought=你想说但还没说的话；memberImpression=对某位群友的印象。记忆会持久化，并在后续唤醒/qq_get_prompt 中自动出现。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).describe('记忆类别'),
    content: z.string().describe('记忆内容，例如话题、想说的话、对某人的印象标签'),
    extra: z.object({
      target: z.string().optional().describe('memberImpression 时的群友名字/昵称'),
      participants: z.array(z.string()).optional().describe('activeTopic 的参与者列表'),
      pendingQuestion: z.string().optional().describe('activeTopic 里还没问出口的问题'),
      motivation: z.string().optional().describe('pendingThought 的动机，如 curiosity/sociability'),
      expiresAtMs: z.number().optional().describe('pendingThought 过期毫秒数，默认 2 小时')
    }).optional().describe('附加信息')
  },
  async ({ key, token, category, content, extra }) => {
    try {
      const data = await agentApi('/api/socialV2/memory-append', {
        method: 'POST',
        body: JSON.stringify({ key, category, content, extra: extra || {} }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记忆写入失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_memory_query',
  '查看当前会话的轻量记忆：进行中的话题、你想说但还没说的话、对群友的印象（只读）。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).optional().describe('可选：只看某一类记忆')
  },
  async ({ key, token, category }) => {
    try {
      const q = new URLSearchParams({ key });
      if (category) q.set('category', category);
      const data = await agentApi(`/api/socialV2/memory?${q.toString()}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记忆读取失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_memory_remove',
  '删除一条轻量记忆：activeTopic/pendingThought 用 content 匹配原文删除；memberImpression 用 target 参数指定群友名字删除。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).describe('记忆类别'),
    content: z.string().optional().describe('要删除的话题/想法原文（memberImpression 不需要）'),
    target: z.string().optional().describe('memberImpression 时要删除的群友名字')
  },
  async ({ key, token, category, content, target }) => {
    try {
      const data = await agentApi('/api/socialV2/memory-remove', {
        method: 'POST',
        body: JSON.stringify({ key, category, content: content || '', target: target || '' }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记忆删除失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_memory_clear',
  '清空轻量记忆：不传 category 清空全部；传 activeTopic/pendingThought/memberImpression 只清空对应类别。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).optional().describe('要清空的类别，缺省清空全部')
  },
  async ({ key, token, category }) => {
    try {
      const data = await agentApi('/api/socialV2/memory-clear', {
        method: 'POST',
        body: JSON.stringify({ key, category: category || '' }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记忆清空失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_slang_query',
  '查看当前已确认的群聊黑话/梗/网络表达（只读）。返回已确认词条列表和格式化黑话表；遇到不熟悉的词可先查这里，再决定是否搜索/使用。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().min(1).describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    q: z.string().optional().describe('可选搜索词，按词条/含义/用法/示例过滤')
  },
  async ({ key, token, q }) => {
    try {
      const query = q ? `&q=${encodeURIComponent(String(q))}` : '';
      const data = await agentApi(`/api/socialV2/slang/query?key=${encodeURIComponent(key)}${query}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查询黑话失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_slang_submit',
  '把你在群里经常看到但不确定含义/用法的陌生词、黑话、梗或网络表达提交给管理员筛选。提交后进入候选库，管理员确认后会被写入黑话提示词，成为你后续可查询和使用的记忆。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    content: z.string().describe('要提交的陌生词/黑话/梗（最多 50 字）'),
    context: z.string().optional().describe('可选：你是在什么语境/哪条消息里看到的，帮助管理员判断')
  },
  async ({ key, token, content, context }) => {
    try {
      const data = await agentApi('/api/socialV2/slang/submit', {
        method: 'POST',
        body: JSON.stringify({ key, content, context: context || '' }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `提交黑话失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

// ── 图片/表情查看工具（一代/二代仿真共用） ─────────────────────────────────
if (cfg.socialV2?.tools?.getImages !== false) {
  server.tool(
    'qq_get_message_images',
    '获取指定 QQ 消息中的图片/表情，并直接以图像内容返回给模型（视觉模型可“看懂”）。当消息文本里出现 [图片]、[表情] 或 hasMedia=true 时调用。支持一条消息里的多张图片/表情；二代模式下必须携带会话令牌。**动图（GIF/动态表情）会被桥接抽帧拼成多格图再给你**：说明里会写「动图 N 帧/…s，已抽 X 帧拼成 A×B 网格，行优先 左上→右下」——按格子顺序理解动作即可，不要把它当成一张九宫格照片；没有这类说明就是静态图。体积过大的图会被自动缩放/重编码，说明里会给出原始尺寸与体积；如果真的压不到可用体积，返回里会直接写明原因（例如「超过上限」），此时如实告诉对方你看不到，不要编造画面。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      messageId: z.union([z.number(), z.string()]).describe('要查看的消息 id（QQ 消息 id 可为负数；二代也可用本地 seq）'),
      token: z.string().optional().describe('二代会话令牌（reserved2 下必填，见唤醒提示中的【会话令牌】）')
    },
    async ({ key, messageId, token }) => {
      try {
        const q = new URLSearchParams({ key, messageId: String(messageId) });
        const data = await agentApi(`/api/images/message?${q.toString()}`, {
          headers: token ? { 'x-agent-token': token } : {},
          timeoutMs: 180000
        });
        const images = Array.isArray(data?.images) ? data.images : [];
        if (!images.length) {
          return { content: [{ type: 'text', text: `消息 ${messageId} 没有可返回的图片/表情：${data?.note || '未找到'}` }] };
        }
        const content = [];
        const textParts = [];
        for (const img of images) {
          if (img?.data && img?.mimeType) {
            textParts.push(`[${img.kind === 'face' ? '表情' : '图片'}${img.index ?? ''}${img.text ? ' ' + img.text : ''}]`);
            content.push({ type: 'image', mimeType: img.mimeType, data: img.data });
          } else {
            textParts.push(`[${img.kind === 'face' ? '表情' : '图片'}${img.index ?? ''}${img.text ? ' ' + img.text : '（获取失败）'}]`);
          }
        }
        if (textParts.length) {
          content.unshift({ type: 'text', text: `消息 ${messageId} 的媒体内容（${images.length} 项）：\n${textParts.join('\n')}` });
        }
        return { content };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取图片失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// ── 表情包体系工具（二代仿真模式） ─────────────────────────────────────────
if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.listStickers !== false) {
  server.tool(
    'qq_list_stickers',
    '查看 QQ 账号上已收藏的表情包（自定义表情）列表：包含 emoji_id、备注 desc、本地笔记 localNote、标签 tags、使用次数等。可通过 query 按备注/笔记/标签搜索；无备注的表情可以先调用 qq_get_sticker_image 看图理解，再用 qq_sticker_note 记下含义。刚新增/删除表情后如需立即同步，请传 refresh=true。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      query: z.string().optional().describe('可选搜索词，按备注/本地笔记/标签/用法过滤'),
      count: z.number().optional().describe('最多返回条数，默认 48，受 socialV2.sticker.maxListCount 配置上限约束（当前通常 100）'),
      refresh: z.boolean().optional().describe('是否强制从 QQ 重新同步收藏表情，默认 false（走缓存）')
    },
    async ({ key, token, query, count, refresh }) => {
      try {
        // 强制同步走 POST：GET 上的 refresh 参数会让「读接口」产生写副作用
        // （真的去问 OneBot 拉收藏表情并落盘 state/stickers.json），
        // 从而绕开控制台对所有非 GET 请求的 CSRF 防护（一个 <img src=...> 就能触发）。
        const data = await agentApi('/api/socialV2/sticker-list', {
          method: 'POST',
          headers: { 'x-agent-token': token },
          body: JSON.stringify({ key, query: query ? String(query) : '', count, refresh: refresh === true, token })
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取表情列表失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.getStickerImage !== false) {
  server.tool(
    'qq_get_sticker_image',
    '获取指定收藏表情的图片内容并直接以图像返回给模型（视觉模型可“看懂”）。当 qq_list_stickers 返回的表情 desc/localNote 为空、或你想确认表情实际长什么样时调用。stickerId 可用 qq_list_stickers 返回的 id / md5 / url。动图表情会被抽帧拼成多格图（行优先：左上→右下），说明里会写帧数与网格尺寸；体积过大时会自动缩放，说明里会给出原始尺寸。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）')
    },
    async ({ key, token, stickerId }) => {
      try {
        const q = new URLSearchParams({ key, stickerId: String(stickerId) });
        const data = await agentApi(`/api/socialV2/sticker-image?${q.toString()}`, { headers: { 'x-agent-token': token }, timeoutMs: 180000 });
        if (!data?.image?.data || !data?.image?.mimeType) {
          return { content: [{ type: 'text', text: `表情没有可返回的图片：${errorText(data?.error, '未知')}` }], isError: true };
        }
        const content = [
          { type: 'text', text: `表情 ${data.sticker?.id || stickerId}${data.sticker?.desc ? '（备注：' + data.sticker.desc + '）' : ''} 的图片内容：${data.note ? '（' + data.note + '）' : ''}` },
          { type: 'image', mimeType: data.image.mimeType, data: data.image.data }
        ];
        return { content };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取表情图片失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.sendSticker !== false) {
  server.tool(
    'qq_send_sticker',
    '在指定会话发送一个 QQ 收藏表情包（自定义表情）。stickerId 用 qq_list_stickers 返回的 id / md5 / url。注意：一条消息只能是一张表情，不能在同一气泡里附带文字；想说的话请先用 qq_send_message / qq_reply 作为单独气泡发送，再单独发这张表情。需要引用/点名时可用 replyToMessageId / atUserId（群聊）。真人偶尔用表情包很自然，但别刷屏。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
      replyToMessageId: z.union([z.number(), z.string()]).optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
      atUserId: z.union([z.number(), z.string()]).optional().describe('要 @ 的群成员 QQ 号（群聊中可选，私聊不可用）')
    },
    async ({ key, token, stickerId, replyToMessageId, atUserId }) => {
      try {
        const data = await agentApi('/api/socialV2/send-sticker', {
          method: 'POST',
          body: JSON.stringify({ key, stickerId: String(stickerId), replyToMessageId, atUserId: atUserId ?? null }),
          headers: { 'x-agent-token': token },
          timeoutMs: 300000
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发送表情失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

  // 按备注直接发收藏表情：不用先记 id，说「发个委屈的表情」就够
  server.tool(
    'qq_send_sticker_by_note',
    '按备注/意思直接发一张 QQ 收藏表情（不用记 id）。note 传你想表达的意思，例如「委屈」「抱抱」「晚安」「夸人」，会去你收藏里找备注最接近的那张发出去；找不到会告诉你有哪几张可选。一条消息只能发一张。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌'),
      note: z.string().describe('想表达的意思/表情备注关键词'),
      replyToMessageId: z.union([z.number(), z.string()]).optional().describe('要引用的消息 id（可选）')
    },
    async ({ key, token, note, replyToMessageId }) => {
      try {
        const list = await agentApi('/api/socialV2/sticker-list', {
          method: 'POST',
          headers: { 'x-agent-token': token },
          body: JSON.stringify({ key, query: String(note ?? ''), count: 60, refresh: false, token })
        });
        const items = Array.isArray(list?.items) ? list.items : (Array.isArray(list?.stickers) ? list.stickers : []);
        if (!items.length) {
          const all = await agentApi('/api/socialV2/sticker-list', {
            method: 'POST',
            headers: { 'x-agent-token': token },
            body: JSON.stringify({ key, query: '', count: 60, refresh: false, token })
          });
          const names = (Array.isArray(all?.items) ? all.items : []).map((s) => s.desc || s.localNote || '').filter(Boolean).slice(0, 20);
          return { content: [{ type: 'text', text: `没找到「${note}」这张。你现在能发的有：${names.join('、') || '（收藏里还没有带备注的表情）'}` }] };
        }
        const pick = items[0];
        const stickerId = pick.emojiId || pick.emoji_id || pick.id || pick.md5 || pick.url;
        if (!stickerId) return { content: [{ type: 'text', text: '这张表情没有可用标识，换个说法试试' }], isError: true };
        const data = await agentApi('/api/socialV2/send-sticker', {
          method: 'POST',
          body: JSON.stringify({ key, stickerId: String(stickerId), replyToMessageId, atUserId: null }),
          headers: { 'x-agent-token': token },
          timeoutMs: 300000
        });
        return { content: [{ type: 'text', text: `发出去了：「${pick.desc || pick.localNote || note}」` + (data?.ok ? '' : '（返回异常）') }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发收藏表情失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.collectSticker !== false) {
  server.tool(
    'qq_collect_sticker',
    '收藏当前会话里别人发的一张表情/图片到你的 QQ 收藏表情，并可写一句简短备注（如“好图偷了，兄弟”）。messageId 用 qq_get_unread_messages / qq_get_recent_messages 返回的 messageId 或 seq。注意：不要频繁收藏，只在真的觉得有意思/好用/戳中你时才偷图；收藏后你可以在 qq_list_stickers 里看到并继续使用。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      messageId: z.string().describe('要收藏的那条消息的 messageId 或 seq（来自 qq_get_unread_messages / qq_get_recent_messages）'),
      remark: z.string().optional().describe('简短备注，最多 20 字，例如“好图偷了，兄弟”')
    },
    async ({ key, token, messageId, remark }) => {
      try {
        const data = await agentApi('/api/socialV2/collect-sticker', {
          method: 'POST',
          body: JSON.stringify({ key, messageId: String(messageId), remark: remark || '' }),
          headers: { 'x-agent-token': token },
          timeoutMs: 60000
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `收藏表情失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

if (cfg.socialV2?.voice?.enabled !== false && cfg.socialV2?.tools?.sendVoice !== false) {
  server.tool(
    'qq_send_voice',
    '在指定会话发一条 QQ 语音（把语音库里准备好的音频当语音条发出去）。voice 传 qq_list_voices 返回的 name（文件名，可带子目录），也可以直接传语音库里的文件名（不带扩展名也能匹配）。注意：① 只能发语音库（qq-bridge/audio/）里的文件，不能发任意本地路径，也不能发 URL/base64；② 受时长与频率上限约束（见 qq_list_voices 的 limits），超限会被拒绝；③ 语音是「开口说话」的强表达，别滥用，闲聊里偶尔发一条即可；④ 返回的 verified=true 表示已经用 get_msg 回读到这条消息的 record 段（语音确实落地了）—— 只有 verified=true 才能对用户说你发了语音；⑤ readback 只对「收到的」语音有意义（QQ 会转写别人的语音），自己发的语音一般拿不到转写文本，默认关闭，别依赖它。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      voice: z.string().describe('语音库里的文件名（来自 qq_list_voices 的 name，可带子目录/可省略扩展名）'),
      label: z.string().optional().describe('可选：写进会话记录里的说明，如「说了句晚安」'),
      verify: z.boolean().optional().describe('是否回读校验语音已落地（默认 true，建议保持开启）'),
      readback: z.boolean().optional().describe('是否额外索取 QQ 转写文本（自己发的语音通常没有，默认 false）')
    },
    async ({ key, token, voice, label, verify, readback }) => {
      try {
        const data = await agentApi('/api/socialV2/send-voice', {
          method: 'POST',
          body: JSON.stringify({
            key,
            voice: String(voice),
            label: label || '',
            verify: verify !== false,
            readback: readback === true,
            token
          }),
          headers: { 'x-agent-token': token },
          timeoutMs: 300000
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发送语音失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // QQ_SAY_V1：一句话 → BreezeBlue 合成 → 直接发语音条。她"开口说话"用这个。
  server.tool(
    'qq_say',
    '用声音说一句话：把文字合成为你的声音（BreezeBlue 机灵版），然后直接发成 QQ 语音条。适合短句（建议 ≤60 字，最多 300）；长内容还是用文字。同一条消息不要既发文字又发语音重复。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌'),
      text: z.string().describe('要说的话（建议 ≤60 字）'),
      tone: z.string().optional().describe('可选：指定语气（如「轻轻地说」「有点兴奋」「撒娇」）；不填则按当前心情自动决定'),
      label: z.string().optional().describe('可选：会话记录里的说明，例如「说了句晚安」')
    },
    async ({ key, token, text, tone, label }) => {
      try {
        await voiceGuard(key, token);
        const body = String(text || '').trim();
        if (!body) throw new Error('内容不能为空');
        if (Array.from(body).length > 300) throw new Error('太长了：语音一条别超过 300 字');
        // VOICE_MOOD_V1：语气跟着心情走（读 state/mood.json），也可用 tone 手动指定
        let moodBias = '';
        try {
          const m = JSON.parse(fs.readFileSync(path.join(stateDirectory, 'mood.json'), 'utf8'));
          const d = m.dims || {};
          const parts = [];
          if (Number(m.energy) < 30) parts.push('声音轻、慢一点，像有点困');
          if (Number(d.joy) >= 55) parts.push('语速轻快、尾音上扬');
          if (Number(d.sweet) >= 55) parts.push('语气软一点、亲近');
          if (Number(d.ache) >= 40 || Number(d.worry) >= 45) parts.push('温柔、带点心疼');
          if (Number(d.sad) >= 45 || Number(m.mood) < 35) parts.push('情绪低落、声音放小');
          if (Number(d.jealous) >= 40) parts.push('有点不服气、嘴硬');
          if (!parts.length) parts.push('自然、平时的说话状态');
          moodBias = parts.join('；');
        } catch {}
        const style = String(tone || '').trim() ? String(tone).trim() : moodBias;
        const sayArgs = [path.join(VOICE_DIR, 'breeze-tts.mjs'), '--text', body];
        if (style) sayArgs.push('--instructions', style);
        const out = execFileSync(process.execPath, sayArgs, {
          env: helperEnv, encoding: 'utf8', timeout: 120000, windowsHide: true,
        });
        const info = JSON.parse(String(out).trim().split('\n').filter(Boolean).pop());
        if (!info.ok) throw new Error(info.error || '语音合成失败');
        const name = String(info.file).split(/[\\/]/).pop();
        const data = await agentApi('/api/socialV2/send-voice', {
          method: 'POST',
          body: JSON.stringify({ key, voice: name, label: label || '', verify: true, token }),
          headers: { 'x-agent-token': token },
          timeoutMs: 300000
        });
        const detail = data?.detail ? '｜' + data.detail : '';
        return { content: [{ type: 'text', text: '语音已发出' + detail + '（' + info.credits + ' credits）' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: '说语音失败：' + String(error?.message ?? error).slice(0, 240) }], isError: true };
      }
    }
  );

  server.tool(
    'qq_list_voices',
    '查看可用的语音库（qq-bridge 的 audio 目录里准备好的音频文件）：文件名、时长、大小。想发语音前先调用这个看有哪些能发（名字用返回的 name）。返回里 limits 是时长/体积/频率上限。语音库里没有合适内容时不要硬发，也不要假装发了语音。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      probe: z.boolean().optional().describe('是否逐个探测时长（默认 true；文件多时可传 false 加快）')
    },
    async ({ key, token, probe }) => {
      try {
        const q = new URLSearchParams({ key });
        if (probe === false) q.set('probe', '0');
        const data = await agentApi(`/api/socialV2/voices?${q.toString()}`, { headers: { 'x-agent-token': token } });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取语音库失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

if (cfg.socialV2?.tools?.getSelfImage !== false) {
  server.tool(
    'qq_get_self_image',
    '查看你自己的默认 Q 版形象图片。当你被问“你长什么样/发张自拍/你是什么形象”时，可以调用这个工具看自己的样子；返回的图片会直接进入你的视觉上下文。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
    },
    async ({ key, token }) => {
      try {
        const q = new URLSearchParams({ key });
        const data = await agentApi(`/api/socialV2/self-image?${q.toString()}`, { headers: { 'x-agent-token': token } });
        if (!data?.image?.data || !data?.image?.mimeType) {
          return { content: [{ type: 'text', text: `没有可返回的形象图片：${errorText(data?.error, '未知')}` }], isError: true };
        }
        return {
          content: [
            { type: 'text', text: '这是你的默认 Q 版形象：' },
            { type: 'image', mimeType: data.image.mimeType, data: data.image.data }
          ]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取形象图片失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.stickerNote !== false) {
  server.tool(
    'qq_sticker_note',
    '给一个收藏表情记录你自己的理解/备注/标签/用法，供以后选择表情时参考。这是本地记忆，不会修改 QQ 账号的官方备注；适合对没有备注的表情看图后记住含义。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
      note: z.string().optional().describe('你理解的表情含义/适合场景，最多 200 字'),
      tags: z.array(z.string()).optional().describe('可选标签，如 ["嘲讽","笑哭","怼人"]'),
      usage: z.string().optional().describe('可选用法说明，最多 200 字')
    },
    async ({ key, token, stickerId, note, tags, usage }) => {
      try {
        const payload = { key, stickerId: String(stickerId) };
        if (note !== undefined && note !== null) payload.note = String(note);
        if (tags !== undefined && tags !== null) payload.tags = Array.isArray(tags) ? tags.map(String) : [];
        if (usage !== undefined && usage !== null) payload.usage = String(usage);
        const data = await agentApi('/api/socialV2/sticker-note', {
          method: 'POST',
          body: JSON.stringify(payload),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `记录表情备注失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.setStickerRemark !== false) {
  server.tool(
    'qq_set_sticker_remark',
    '修改 QQ 账号里收藏表情的官方备注（desc）。这是写操作，会直接影响 QQ 账号的表情备注；仅在管理员明确允许（socialV2.tools.setStickerRemark=true）时可用。一般优先用 qq_sticker_note 记录自己的理解，不要随意改官方备注。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
      remark: z.string().describe('新的表情备注，最多 50 字')
    },
    async ({ key, token, stickerId, remark }) => {
      try {
        const data = await agentApi('/api/socialV2/sticker-remark', {
          method: 'POST',
          body: JSON.stringify({ key, stickerId: String(stickerId), remark: String(remark || '') }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `修改表情备注失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// ── 合并转发消息查看工具（二代仿真模式） ────────────────────────────────────
if (cfg.socialV2?.tools?.getForwardMsg !== false) {
  server.tool(
    'qq_get_forward_msg',
    '查看当前会话中出现的合并转发消息/聊天记录内容（只读）。当消息文本里出现 `[转发消息 id=...]`，或 `qq_get_unread_messages` / `qq_get_recent_messages` / `qq_get_message_detail` 返回的某条消息带 `forwardIds` / `hasForward: true` 时调用。只能查看当前会话确实收到过的转发消息 id，不能任意读取。返回内容会包含每条消息的 text、media（图片/表情元数据）与 nestedForwardIds；如果合并转发里有图片，工具会直接把最多 5 张图片以图像内容返回给视觉模型；如果里面有嵌套合并转发，会附带嵌套转发 id 和前几条预览，必要时可继续用本工具查看嵌套 id。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      id: z.string().describe('合并转发消息 id（来自消息里的 [转发消息 id=...] 或 forwardIds 数组）')
    },
    async ({ key, token, id }) => {
      try {
        const q = new URLSearchParams({ key, id: String(id) });
        const data = await agentApi(`/api/socialV2/forward-message?${q.toString()}`, {
          headers: { 'x-agent-token': token },
          timeoutMs: 120000
        });
        const content = [{ type: 'text', text: serializeModelData(data) }];
        // 收集所有层级的图片/表情元数据（含嵌套预览），最多返回 5 张。
        const images = [];
        const seen = new Set();
        const collectMedia = (msgs) => {
          if (!Array.isArray(msgs)) return;
          for (const m of msgs) {
            if (!m || typeof m !== 'object') continue;
            for (const media of Array.isArray(m.media) ? m.media : []) {
              if (!media || typeof media !== 'object') continue;
              const keyId = media.url || media.file || media.faceId || '';
              if (!keyId || seen.has(keyId)) continue;
              seen.add(keyId);
              images.push(media);
            }
          }
        };
        collectMedia(data?.messages);
        if (Array.isArray(data?.nestedPreviews)) {
          for (const np of data.nestedPreviews) collectMedia(np?.messages);
        }
        const MAX_IMAGES = 5;
        const imageTexts = [];
        if (images.length) {
          try {
            const mediaRes = await agentApi('/api/socialV2/forward-media', {
              method: 'POST',
              body: JSON.stringify({ key, media: images.slice(0, MAX_IMAGES) }),
              headers: { 'x-agent-token': token },
              timeoutMs: 180000
            });
            const mediaImages = Array.isArray(mediaRes?.images) ? mediaRes.images : [];
            for (const img of mediaImages) {
              if (img?.data && img?.mimeType) {
                content.push({ type: 'image', mimeType: img.mimeType, data: img.data });
                imageTexts.push(`[转发内图片${img.index != null ? ' ' + img.index : ''}${img.text ? ' ' + img.text : ''}]`);
              } else {
                imageTexts.push(`[转发内图片${img.index != null ? ' ' + img.index : ''}（${img.text || '获取失败'}）]`);
              }
            }
          } catch (error) {
            imageTexts.push(`[转发内图片（批量获取失败：${error?.message ?? error}）]`);
          }
        }
        if (imageTexts.length) {
          content.unshift({ type: 'text', text: `合并转发 ${id} 的图片内容（${imageTexts.length} 项）：\n${imageTexts.join('\n')}` });
        }
        return { content };
      } catch (error) {
        return { content: [{ type: 'text', text: `查看合并转发失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

// Batch the catalogue update so MCP clients only need to fetch the list once.
function refreshQqIntegration() {
  if (!qqTools.length) return;
  const enabled = qqIntegrationEnabled();
  if (qqTools[0].enabled === enabled) return;
  for (const tool of qqTools) tool.enabled = enabled;
  server.sendToolListChanged();
}
refreshQqIntegration();
return refreshQqIntegration;
}
