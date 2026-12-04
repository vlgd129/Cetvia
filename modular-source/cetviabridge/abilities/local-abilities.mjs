import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAbilityModuleRoutes, wrapAbilityHandler } from './module-abilities.mjs';
import { providerNames, qqNames } from './native-tools.mjs';
import groupOf from './modules-map.json' with { type: 'json' };

export const localNames = Object.freeze({
  qq_memory_read: 'memory_read',
  qq_memory_query: 'qq_memory_query',
  qq_memory_append: 'qq_memory_append',
  qq_memory_note: 'qq_memory_note',
  diary_add: 'diary',
  pending_note: 'pending_note',
  set_moment: 'local_moment',
  qq_feel: 'qq_feel',
  qq_learn: 'qq_learn',
  qq_entity_judge: 'entity_judge',
  qq_costs: 'qq_costs',
});

export const nativeTools = Object.freeze({
  ...localNames,
  ...qqNames,
  ...Object.fromEntries(providerNames.map(name => [name, groupOf[name]])),
});

function assertDirectory(directory) {
  if (!fs.lstatSync(directory).isDirectory() || path.relative(directory, fs.realpathSync.native(directory))) {
    throw new Error('Cetvia 本地能力目录无效。');
  }
}

export function createLocalAbilities(local) {
  assertDirectory(local);
  const directory = path.join(local, 'abilities');
  const configFile = path.join(directory, 'modules.json');
  const auditFile = path.join(directory, 'module-blocks.jsonl');
  function readConfig() {
    try {
      assertDirectory(directory);
      const stat = fs.lstatSync(configFile);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) throw Error('本地能力配置无效。');
      return JSON.parse(fs.readFileSync(configFile, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }
  function writeConfig(config) {
    try { fs.mkdirSync(directory, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    assertDirectory(directory);
    const temporary = path.join(directory, randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, configFile);
    } finally {
      try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  const route = createAbilityModuleRoutes({ readConfig, writeConfig, auditFile });
  return {
    guard(name, execute) {
      return wrapAbilityHandler(name, execute, { readConfig, auditFile });
    },
    async panel(operation, input) {
      const url = new URL('http://localhost/api/panel/modules');
      let method = 'GET', change;
      if (operation === 'abilityAudit') url.pathname += '/audit';
      else if (operation === 'abilityUpdate') {
        if (typeof input?.id !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/.test(input.id) ||
            (typeof input.enabled === 'boolean') === (typeof input.installed === 'boolean')) throw Error('能力开关参数无效。');
        url.pathname += '/' + input.id;
        method = 'POST';
        change = Object.hasOwn(input, 'enabled') ? { enabled: input.enabled } : { installed: input.installed };
      } else if (operation !== 'abilityRegistry') throw Error('未知的能力操作。');
      let result;
      await route({
        url, method, consoleRequest: true, readBody: () => change,
        sendJson(value) { result = value; },
      });
      if (!result?.ok) throw Error(result?.error ?? '读取本地能力失败。');
      const decorate = module => ({
        ...module,
        nativeCount: module.tools.filter(tool => Object.hasOwn(nativeTools, tool)).length,
      });
      if (result.modules) return { ...result, source: 'local', modules: result.modules.map(decorate) };
      if (result.module) return { ...result, module: decorate(result.module) };
      return result;
    },
  };
}

