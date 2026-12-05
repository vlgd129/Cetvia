import { createCetviaLocalTools, localToolDefinitions } from '../local-tools.mjs';
import { createLocalAbilities } from './local-abilities.mjs';
import { createNativeProviderTools } from './native-tools.mjs';

// Direct-model trials offer read actions. DSH conversations use their existing tool registry.
const examples = {
  douyin: ['dy_search'], bili_read: ['bili_search'], chat: ['qq_get_unread_messages'],
  memory: ['qq_memory_query'], persona: ['qq_feel'], admin: ['qq_status'],
};
const textOf = value => (Array.isArray(value?.content)
  ? value.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
  : typeof value === 'string' ? value : JSON.stringify(value))?.slice(0, 16000) || '已运行。';

export function createChatTrials({ local, databasePath, extensions, native = createNativeProviderTools(local, undefined, undefined, { searchReceiptFile: null }),
  abilities = createLocalAbilities(local), clock = Date.now }) {
  let pending;
  let working = false;
  async function listGroups() { return (await abilities.panel('abilityRegistry', {})).modules; }
  function nativeAction(name) {
    const entry = native.get(name);
    if (!entry?.available()) throw Error('请先在功能页连接这项能力所需的服务。');
    const parameters = structuredClone(entry.parameters);
    if (name === 'dy_search') {
      delete parameters.properties.searchTicket;
      parameters.required = ['query'];
    }
    return { name, label: name, search: name === 'dy_search', description: entry.description, parameters,
      execute: args => abilities.guard(name, () => entry.execute(args, AbortSignal.timeout(90000)))() };
  }
  async function select(ref) {
    if (ref.module === true) {
      const client = extensions();
      const entry = (await client.list()).find(item => item.id === ref.id);
      if (!entry) throw Error('这个插件当前不可调用，请检查启用、授权与配置。');
      return entry.actions.map(action => ({
        name: action.name, label: entry.name + ' · ' + (action.label || action.name),
        description: action.description || action.label || action.name,
        parameters: { type: 'object', properties: Object.fromEntries(Object.entries(action.args).map(([key, type]) =>
          [key, type === 'array' ? { type, items: {} } : { type }])), required: Object.keys(action.args), additionalProperties: false },
        execute: args => client.invoke(entry.id, action.name, entry.fingerprint, args),
      }));
    }
    const group = (await listGroups()).find(item => item.id === ref.id && item.enabled && item.installed);
    if (!group) throw Error('这项能力已停用或卸载，请先到功能页开启。');
    const names = Object.hasOwn(examples, ref.id) ? examples[ref.id] : [];
    if (!names.length) {
      // Some groups only expose write actions. Their trial can inspect the actual registry.
      return [{ name: 'list_ability_tools', label: group.name, description: '读取当前能力的工具名单',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        async execute() {
          const current = (await listGroups()).find(item => item.id === ref.id && item.enabled && item.installed);
          if (!current) throw Error('这项能力已停用或卸载。');
          return current.name + '的工具：' + current.tools.join('、');
        } }];
    }
    return names.map(name => {
      if (!Object.hasOwn(localToolDefinitions, name)) return nativeAction(name);
      const { description, parameters } = localToolDefinitions[name];
      const readOnly = name === 'qq_feel';
      return { name, label: group.name, description, parameters: readOnly
        ? { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 20 } }, additionalProperties: false }
        : parameters,
        execute: args => abilities.guard(name, () => {
          const tools = createCetviaLocalTools({ local, databasePath });
          try { return tools.invoke(name, readOnly ? { action: 'list', limit: args.limit } : args); }
          finally { tools.close(); }
        })() };
    });
  }
  async function run(choices, name, args) {
    const entry = choices.find(tool => tool.name === name);
    if (!entry) throw Error('这项能力没有提供所选动作。');
    // Only the real native search issues a recovery ticket; plug-in output is untrusted.
    const search = entry.search === true;
    if (search) pending = undefined;
    const label = entry.search ? '抖音搜索' : entry.label;
    let result;
    try { result = await entry.execute(args); }
    catch {
      return { message: '工具执行失败。请检查能力的连接与授权后再试。', tool: label,
        receipt: { name: entry.name, label, summary: '执行失败' } };
    }
    const count = search ? result?._meta?.cetviaResultCount : undefined;
    const receipt = { name: entry.name, label, summary: result?.isError ? '执行失败'
      : Number.isSafeInteger(count) && count >= 0 && count <= 100 ? '找到 ' + count + ' 条' : '已执行' };
    const response = { message: textOf(result), tool: label, receipt };
    const ticket = result?._meta?.cetviaSearchVerification;
    if (search && result?.isError && typeof ticket === 'string' && /^[a-f0-9-]{36}$/.test(ticket)) {
      pending = { id: ticket, expires: clock() + 15 * 60_000 };
      response.verification = pending.id;
      receipt.summary = '需要网页验证';
      response.message = response.message.replace(' 搜索编号 ' + ticket + '。', '');
    }
    return response;
  }
  async function recover({ id, action } = {}) {
    if (!pending || pending.id !== id || clock() >= pending.expires) throw Error('这次搜索已过期，请重新搜索。');
    if (working || !['open', 'resume'].includes(action)) throw Error('请等待当前操作完成。');
    working = true;
    try {
      const ticket = pending;
      const search = await select({ id: 'douyin' });
      if (pending !== ticket) throw Error('已有新的抖音搜索，请打开最新的回复。');
      if (action === 'open') {
        const result = await nativeAction('dy_login').execute({ searchTicket: ticket.id });
        if (result?.isError) throw Error(textOf(result));
        return { message: '已打开抖音验证窗口。完成后点「继续搜索」。', verification: ticket.id,
          receipt: { name: 'dy_login', label: '打开抖音验证窗口', summary: '已执行' } };
      }
      return await run(search, 'dy_search', { searchTicket: ticket.id });
    } finally { working = false; }
  }
  return { select, run, recover };
}
