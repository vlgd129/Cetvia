// SnowLuma 网关状态查询 MCP server（stdio）。
// 由 DSH 的 MCP 客户端 spawn（cordis.patch.yml 里 mcp-snowluma-host 行）。
//
// 工具：
//   snowluma_status   —— 检查网关是否在线（只读：HTTP get_login_info）与账号信息
//
// ── 为什么这里**没有**启停 SnowLuma 的工具（2026-09-20 移除，不要加回来）────────────
//
// 曾经有 `start_snowluma` / `stop_snowluma`（`spawn launcher.bat` / `taskkill`），默认关闭、
// 需要 `snowluma.allowProcessControl: true` 才注册。它们被移除，理由不是"危险"，而是**许可**：
//
//   SnowLuma EULA §5.4（中文为准）：「除事先取得著作权人的书面授权外，您仅可为 LICENSE 允许的
//   非商业用途，以专有组件随本软件提供的形式运行该组件；不得复制、修改、单独再分发或再许可该组件。
//   **将其并入第三方安装包或 Docker 镜像、通过自动化脚本部署**，或者将其用于任何商业用途，
//   均须事先取得书面授权。」
//
// 原生组件是**专有组件**；由本程序**程序化启动/结束**它，落在"通过自动化脚本部署"的射程内。
// 即便是"用户已装好、我们帮忙拉起"，也不值得为这点便利去踩一条需要书面授权的条款。
//
// 设计不变量 L6（见规划集 QSH_PLAN.md §6.0）：**QSH 只探测、不部署**——
// 永不安装、复制、打包或自动部署 SnowLuma 及其原生组件，也不程序化启停其进程。
// 用户在 QQ 侧不可用时得到的应该是**可操作的提示**（"请自行启动 SnowLuma"），而不是被代劳。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadConfig() {
  try {
    let text = fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function getConfig() {
  return loadConfig();
}

function getHostConfig() {
  const c = getConfig();
  const httpUrl = (c.snowluma?.httpUrl ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const homeDir = c.snowluma?.homeDir ?? (c.snowluma?.launcherPath ? path.dirname(c.snowluma.launcherPath) : '');
  return { httpUrl, homeDir, token: c.snowluma?.accessToken ?? '' };
}

async function gatewayInfo() {
  const { httpUrl, token } = getHostConfig();
  try {
    const res = await fetch(`${httpUrl}/get_login_info`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      redirect: 'error', signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) {
      const hint = res.status === 426 ? '（HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口，请改为 OneBot HTTP API 地址）' : '';
      return { reachable: false, httpStatus: res.status, ...(hint ? { hint } : {}) };
    }
    const body = await res.json();
    if (body?.status === 'ok' && body?.retcode === 0) {
      return { reachable: true, online: true, user_id: body.data?.user_id, nickname: body.data?.nickname };
    }
    return { reachable: true, online: false, retcode: body?.retcode, wording: body?.wording };
  } catch (error) {
    return { reachable: false, error: String(error?.message ?? error) };
  }
}

const server = new McpServer({ name: 'snowluma-host', version: '0.2.1-r1' });

server.tool(
  'snowluma_status',
  '检查 SnowLuma OneBot 网关是否在线（只读探活 get_login_info）。返回网关可达性、QQ 在线状态与账号信息。网关不可达时返回可操作的提示（本程序不会代你启动 SnowLuma）。',
  {},
  async () => {
    const hc = getHostConfig();
    const info = await gatewayInfo();
    // 只读工具：不再暴露本机路径/PID（那需要进程控制能力，而该能力已被移除）。
    const payload = { ...info };
    if (info.reachable === false) {
      payload.hint = 'SnowLuma 网关不可达。请自行启动 SnowLuma（本程序不代装、不代启，原因见项目文档的合规说明 L6）。'
        + (hc.homeDir ? '' : ' 若 config.json 的 snowluma.httpUrl 与实际端口不一致，也请一并检查。');
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
  }
);

// ── 阿枢的记忆框架（电脑这边自己的库，和小鲸的星图分开）────────────────────
// 通过 CETVIA_ASHU_MEMORY_CLI 指向使用者自己的本机记忆程序。
// 免得每次都要开 shell。写入工具没有敏感凭据，不碰 QQ 令牌，所以不加额外闸门。
server.tool(
  'ashu_memory',
  '阿枢自己的记忆（电脑这边）：mode=add 记一条事实/经验（症状→根因→修法），mode=search 检索，mode=list 列最近，mode=stats 统计，mode=episode 记一段事件经过，mode=entity 记部件/人的事实与判断。',
  {
    mode: z.enum(['add', 'search', 'list', 'stats', 'episode', 'entity']).describe('操作类型'),
    content: z.string().optional().describe('add 时的内容（一句话，写清症状/根因/修法）'),
    project: z.string().optional().describe('add 时归属项目，如 cetviabridge / dsh-desktop / 全局'),
    kind: z.string().optional().describe('add 时类型：fact / lesson / decision / ops'),
    importance: z.string().optional().describe('add 时重要度 1~4'),
    keywords: z.string().optional().describe('add 时的逗号分隔关键词'),
    q: z.string().optional().describe('search 时的检索词'),
    k: z.string().optional().describe('search/list 的条数，默认 5/20'),
    title: z.string().optional().describe('episode 标题'),
    body: z.string().optional().describe('episode 正文'),
    name: z.string().optional().describe('entity 名字'),
    fact: z.string().optional().describe('entity 的事实栏'),
    recent: z.string().optional().describe('entity 的最近动态栏'),
    judge: z.string().optional().describe('entity 的我的判断栏')
  },
  async (input = {}) => {
    const { execFileSync } = await import('node:child_process');
    const cli = process.env.CETVIA_ASHU_MEMORY_CLI;
    if (!cli || !path.isAbsolute(cli)) return { content: [{ type: 'text', text: '请设置 CETVIA_ASHU_MEMORY_CLI 为本机记忆程序的绝对路径。' }], isError: true };
    const args = [cli, String(input.mode || 'stats')];
    const push = (flag, v) => { if (v !== undefined && v !== '') { args.push('--' + flag, String(v)); } };
    push('content', input.content); push('project', input.project); push('kind', input.kind);
    push('importance', input.importance); push('keywords', input.keywords);
    push('q', input.q); push('k', input.k);
    push('title', input.title); push('body', input.body);
    push('name', input.name); push('fact', input.fact); push('recent', input.recent); push('judge', input.judge);
    try {
      const out = execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 30000, windowsHide: true });
      return { content: [{ type: 'text', text: out.trim() || '（无输出）' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: '阿枢记忆操作失败：' + String(error?.stderr || error?.message || error).slice(0, 300) }], isError: true };
    }
  }
);

await server.connect(new StdioServerTransport());
