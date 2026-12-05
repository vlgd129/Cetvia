import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z as defaultZod } from 'zod';
import { qqActionDefinitions } from '../qq-actions.mjs';
import integration from '../qq-integration.cjs';
import { registerProviderTools } from './provider-tools.mjs';

const assets = fileURLToPath(new URL('./assets/', import.meta.url));
const owner = Symbol('Cetvia local chat');
export const providerNames = [
  'dy_login', 'dy_feed', 'dy_search', 'dy_view', 'dy_next', 'dy_comments', 'bili_search', 'bili_video', 'bili_watch',
  'bili_comments', 'bili_feed', 'bili_diary', 'bili_dynamic_comments', 'dy_comment_draft',
];
export const qqNames = {
  qq_status: 'getCapabilities',
  qq_list_friends: 'getFriends',
  qq_list_groups: 'getGroups',
  qq_get_group_members: 'getMembers',
  qq_get_active_members: 'getGroupActivity',
  qq_get_group_history: 'getHistory',
  qq_get_recent_messages: 'getHistory',
  qq_get_unread_messages: 'getUnread',
  qq_get_message_detail: 'getDetail',
  qq_get_forward_msg: 'getForward',
  qq_get_message_images: 'getImageBytes',
  qq_collect_sticker: 'collectSticker',
  qq_send_private_message: 'sendPrivate',
  qq_send_group_message: 'sendGroup',
  qq_send_forward: 'sendForward',
  qq_mark_read: 'markRead',
  qq_send_poke: 'poke',
};

function qqConfig(local) {
  if (!integration.readQqIntegration(local)) return null;
  const file = path.join(local, 'cetviabridge', 'config.json');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536 ||
        path.relative(file, fs.realpathSync.native(file))) return null;
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (config.messaging?.toolsEnabled !== true || !/^[A-Za-z0-9_-]{16,128}$/.test(config.consoleToken) ||
        !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) return null;
    return config;
  } catch { return null; }
}

function invariantLocalDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory() || path.relative(directory, fs.realpathSync.native(directory))) {
    throw Error('能力数据目录无效。');
  }
}

export function captureProviderTools(local, z, options = {}) {
  const root = path.join(local, 'abilities');
  const registered = new Map();
  const server = {
    tool(name, description, shape, handler) {
      if (typeof description !== 'string' || typeof handler !== 'function' || registered.has(name)) {
        throw Error('无法加载能力 ' + name);
      }
      registered.set(name, { description, shape, handler });
    }
  };
  registerProviderTools(server, z, {
    ROOT: root, local, assets, readConfig: () => ({}), auditFile: path.join(root, 'provider-calls.jsonl'),
    localOwner: owner, searchReceiptFile: path.join(root, 'bundled-dsh-search.json'), ...options,
  });
  return registered;
}

export function createNativeProviderTools(local, z = defaultZod, fetchImpl = fetch, options) {
  const tools = new Map();
  const registered = captureProviderTools(local, z, options);
  for (const name of providerNames) {
    const { description, shape, handler } = registered.get(name);
    const { key, token, ...visible } = shape;
    const schema = z.object(visible).strict();
    const { $schema, ...parameters } = z.toJSONSchema(schema, { io: 'input' });
    tools.set(name, {
      description, parameters,
      available: () => !name.startsWith('dy_') || process.platform === 'win32',
      execute(args) {
        invariantLocalDirectory(path.join(local, 'abilities'));
        return handler({ ...schema.parse(args), key: '', token: owner });
      }
    });
  }
  for (const [name, action] of Object.entries(qqNames)) {
    const { description, inputSchema, mutates } = qqActionDefinitions[action];
    const parameters = structuredClone(inputSchema);
    if (mutates) {
      delete parameters.properties.requestId;
      parameters.required = parameters.required.filter(field => field !== 'requestId');
    }
    tools.set(name, {
      description, parameters, available: () => qqConfig(local) !== null,
      async execute(args, signal) {
        const config = qqConfig(local);
        if (!config) throw Error('请先在 Cetvia 的功能页开启 QQ 接入，再连接 QQ 并启用工具调用。');
        const response = await fetchImpl('http://127.0.0.1:' + config.port + '/api/cetvia/tools', {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          headers: { 'x-console-token': config.consoleToken, 'content-type': 'application/json' },
          body: JSON.stringify({ name: action, args: mutates ? { ...args, requestId: randomUUID() } : args }),
        });
        const result = await response.json();
        if (!response.ok || !result?.ok) throw Error('QQ 操作不可用，请检查连接及会话权限。');
        if (action === 'getImageBytes' && typeof result.result?.base64 === 'string') {
          return { content: [{ type: 'image', data: result.result.base64, mimeType: result.result.mime }] };
        }
        return result.result;
      }
    });
  }
  return tools;
}
