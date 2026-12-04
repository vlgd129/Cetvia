import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import groupDetails from './modules-def.json' with { type: 'json' };
import groupMap from './modules-map.json' with { type: 'json' };

const PANEL_PATH = '/api/panel/modules';
const TOOL_MODULES_PATH = '/api/panel/tool-modules';
const DAY = 24 * 60 * 60 * 1000;
const definitions = groupDetails.map(group => ({ ...group, tools: [] }));
const byId = new Map(definitions.map(definition => [definition.id, definition]));
const byTool = new Map();
for (const [name, groupId] of Object.entries(groupMap)) {
  const definition = byId.get(groupId);
  if (!definition) throw new Error('能力清单中的工具缺少分组：' + name);
  definition.tools.push(name);
  byTool.set(name, definition);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stateFor(config, id) {
  if (!isObject(config) || (Object.hasOwn(config, 'modules') && !isObject(config.modules))) {
    throw new Error('能力模块配置无法读取。');
  }
  const states = config.modules ?? {};
  const state = Object.hasOwn(states, id) ? states[id]
    : id === 'music' && Object.hasOwn(states, 'chat') ? states.chat : {};
  if (!isObject(state) || ['enabled', 'installed'].some(key => Object.hasOwn(state, key) && typeof state[key] !== 'boolean')) {
    throw new Error('能力模块配置无法读取。');
  }
  const installed = state.installed !== false;
  return {
    enabled: installed && state.enabled !== false,
    installed,
    disabledAt: typeof state.disabledAt === 'string' ? state.disabledAt : null,
    uninstalledAt: installed || typeof state.uninstalledAt !== 'string' ? null : state.uninstalledAt,
  };
}

function blockedMessage(definition, installed) {
  return installed
    ? `「${definition.name}」这个能力现在是关闭的。可以在 Cetvia 的「功能 → 能力模块」中开启。`
    : `「${definition.name}」这个能力已卸载。可以在 Cetvia 的「功能 → 能力模块」中恢复。`;
}

function toolError(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

function callDirectory(auditFile) {
  return path.join(path.dirname(auditFile), 'module-last-calls');
}

function recordCall(auditFile, moduleId) {
  const directory = callDirectory(auditFile);
  const temporary = path.join(directory, randomUUID() + '.tmp');
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, new Date().toISOString(), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, path.join(directory, moduleId + '.txt'));
  } catch {
    // Recording metadata must not change the existing tool result.
  } finally {
    try { fs.unlinkSync(temporary); } catch {}
  }
}

export function wrapAbilityHandler(tool, handler, { readConfig, auditFile }) {
  const definition = byTool.get(tool);
  if (!definition) return handler;
  if (typeof handler !== 'function') throw new TypeError('能力工具缺少处理函数：' + tool);
  return async function (...args) {
    let state;
    try { state = stateFor(readConfig(), definition.id); }
    catch { return toolError('暂时无法读取能力模块设置，请在 Cetvia 的「功能 → 能力模块」中检查。'); }
    if (state.enabled) {
      recordCall(auditFile, definition.id);
      return handler.apply(this, args);
    }

    const message = blockedMessage(definition, state.installed);
    const entry = { at: new Date().toISOString(), tool, moduleId: definition.id, reason: state.installed ? 'disabled' : 'uninstalled' };
    try {
      fs.mkdirSync(path.dirname(auditFile), { recursive: true, mode: 0o700 });
      fs.appendFileSync(auditFile, JSON.stringify(entry) + '\n', { mode: 0o600 });
    } catch {
      // The ability stays blocked when the audit file is unavailable.
    }
    return toolError(message);
  };
}

async function readBlockedCalls(auditFile, limit, now) {
  const stats = new Map();
  const entries = [];
  let blocked24h = 0;
  let blockedToday = 0;
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  try { await fs.promises.stat(auditFile); }
  catch (error) {
    if (error.code === 'ENOENT') return { stats, entries, blocked24h, blockedToday };
    throw error;
  }

  const stream = fs.createReadStream(auditFile);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    let entry;
    try { entry = JSON.parse(line); }
    catch { continue; } // An append may be interrupted after writing part of its final line.
    if (!isObject(entry)) continue;
    const { at, tool, moduleId, reason } = entry;
    const definition = byTool.get(tool);
    const timestamp = typeof at === 'string' ? Date.parse(at) : NaN;
    const historicalMusic = tool === 'qq_send_music' && moduleId === 'chat';
    if (!definition || (definition.id !== moduleId && !historicalMusic) || !Number.isFinite(timestamp) || timestamp > now ||
        (reason !== 'disabled' && reason !== 'uninstalled')) continue;

    const message = blockedMessage(definition, reason === 'disabled');
    const row = { at, tool, moduleId: definition.id, message };
    const summary = stats.get(definition.id) ?? { blocked24h: 0, blockedToday: 0, lastError: null };
    if (timestamp > now - DAY && timestamp <= now) {
      summary.blocked24h += 1;
      blocked24h += 1;
    }
    if (timestamp >= midnight) {
      summary.blockedToday += 1;
      blockedToday += 1;
    }
    if (!summary.lastError || timestamp >= Date.parse(summary.lastError.at)) {
      summary.lastError = { at, tool, message };
    }
    stats.set(definition.id, summary);
    if (limit) {
      if (entries.length === limit) entries.shift();
      entries.push(row);
    }
  }
  return { stats, entries: entries.reverse(), blocked24h, blockedToday };
}

async function publicModule(definition, config, report, auditFile) {
  const summary = report?.stats.get(definition.id);
  let lastCallAt = summary?.lastError?.at ?? null;
  try {
    const timestamp = await fs.promises.readFile(path.join(callDirectory(auditFile), definition.id + '.txt'), 'utf8');
    const time = Date.parse(timestamp);
    if (Number.isFinite(time) && time <= Date.now() && (!lastCallAt || time > Date.parse(lastCallAt))) lastCallAt = timestamp;
  } catch (error) {
    if (error.code !== 'ENOENT') lastCallAt = undefined;
  }
  return {
    ...definition,
    runtime: 'hot',
    ...stateFor(config, definition.id),
    blocked24h: report ? summary?.blocked24h ?? 0 : null,
    blockedToday: report ? summary?.blockedToday ?? 0 : null,
    lastError: summary?.lastError ?? null,
    lastCallAt: lastCallAt ?? undefined,
  };
}

function updateConfig(config, id, change, now) {
  if (!isObject(change) || Object.keys(change).length !== 1 ||
      (typeof change.enabled !== 'boolean' && typeof change.installed !== 'boolean')) {
    throw Object.assign(new Error('请选择启用、停用、卸载或恢复。'), { statusCode: 400 });
  }
  const previous = stateFor(config, id);
  if (!previous.installed && Object.hasOwn(change, 'enabled')) {
    throw Object.assign(new Error('这个能力已卸载，请先恢复。'), { statusCode: 409 });
  }

  const installed = change.installed ?? previous.installed;
  const enabled = installed && (change.enabled ?? (change.installed === true && !previous.installed ? true : previous.enabled));
  const next = { ...config.modules?.[id], installed, enabled };
  if (enabled) delete next.disabledAt;
  else next.disabledAt = previous.disabledAt ?? now;
  if (installed) delete next.uninstalledAt;
  else next.uninstalledAt = previous.uninstalledAt ?? now;
  const states = { ...config.modules };
  if (id === 'chat' && !Object.hasOwn(states, 'music')) states.music = stateFor(config, 'music');
  states[id] = next;
  return { ...config, modules: states };
}

export function createAbilityModuleRoutes({ readConfig, writeConfig, auditFile }) {
  return async function handleAbilityModuleRoute({ url, method, consoleRequest, readBody, sendJson }) {
    if (!isAbilityModuleRoute(url.pathname)) return false;
    const pathname = url.pathname.startsWith(TOOL_MODULES_PATH)
      ? PANEL_PATH + url.pathname.slice(TOOL_MODULES_PATH.length) : url.pathname;
    if (!consoleRequest) {
      sendJson({ ok: false, error: '此操作仅限 Cetvia 控制台。' }, 403);
      return true;
    }
    try {
      if (method === 'GET' && pathname === PANEL_PATH) {
        const report = await readBlockedCalls(auditFile, 0, Date.now()).catch(() => null);
        const config = readConfig();
        const modules = await Promise.all(definitions.map(item => publicModule(item, config, report, auditFile)));
        sendJson({ ok: true, apiVersion: 1, modules, blocked24h: report?.blocked24h ?? null, blockedToday: report?.blockedToday ?? null });
        return true;
      }
      if (method === 'GET' && pathname === PANEL_PATH + '/audit') {
        const requestedLimit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
        const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 50;
        const { entries } = await readBlockedCalls(auditFile, limit, Date.now());
        sendJson({ ok: true, entries });
        return true;
      }
      const id = pathname.slice(PANEL_PATH.length + 1);
      const definition = byId.get(id);
      if (method === 'POST' && definition) {
        const change = await readBody();
        const report = await readBlockedCalls(auditFile, 0, Date.now()).catch(() => null);
        // Read and replace synchronously so overlapping panel requests merge against the latest file.
        const config = updateConfig(readConfig(), id, change, new Date().toISOString());
        writeConfig(config);
        const module = await publicModule(definition, config, report, auditFile);
        sendJson({ ok: true, module });
        return true;
      }
      sendJson({ ok: false, error: '没有找到请求的能力模块或操作。' }, 404);
    } catch (error) {
      const status = error.statusCode ?? 500;
      sendJson({ ok: false, error: status < 500 ? error.message : '无法读取或保存能力模块，请检查本地配置。' }, status);
    }
    return true;
  };
}

export function isAbilityModuleRoute(pathname) {
  return pathname === PANEL_PATH || pathname.startsWith(PANEL_PATH + '/') ||
    pathname === TOOL_MODULES_PATH || pathname.startsWith(TOOL_MODULES_PATH + '/');
}
