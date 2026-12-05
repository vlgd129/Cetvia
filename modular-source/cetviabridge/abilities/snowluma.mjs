import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { registerProviderTools } from './provider-tools.mjs';
import { registerCetviaAbilities } from './extension-tools.mjs';
import integration from '../qq-integration.cjs';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const assets = fileURLToPath(new URL('./assets/', import.meta.url));
const local = path.join(packageRoot, 'local');

function readConfig(file, maxSize) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxSize ||
      path.relative(file, fs.realpathSync.native(file))) throw Error('Cetvia 能力配置无效。');
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

const settings = readConfig(path.join(local, 'cetvia-config.json'), 4096);
const config = settings.existingBridge?.bridgeConfig;
const origin = new URL(settings.existingBridge?.origin);
if (settings.mode !== 'existing-bridge' || typeof config !== 'string' || !path.isAbsolute(config) ||
    path.basename(config).toLowerCase() !== 'config.json' ||
    origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' ||
    origin.username || origin.password || origin.pathname !== '/' || origin.hash || origin.search) {
  throw Error('请先在 Cetvia 连接已有的 QQ 桥接。');
}

const bridgeRoot = path.dirname(config);
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const server = new McpServer({ name: 'snowluma-safe', version: '0.2.23' });
const refreshQqIntegration = registerProviderTools(server, z, {
  ROOT: bridgeRoot,
  local,
  assets,
  searchReceiptFile: path.join(local, 'abilities', 'existing-bridge-search.json'),
  auditFile: path.join(bridgeRoot, 'state', 'module-blocks.jsonl'),
  profile: path.join(dshHome, 'douyin-profile'),
  workspace: path.join(local, 'abilities', 'workspace'),
  qqIntegrationEnabled: () => integration.readQqIntegration(local),
  readConfig: () => {
    const value = readConfig(path.resolve(config), 1024 * 1024);
    return { ...value, consolePort: Number(origin.port || 80) };
  },
});

const extensions = registerCetviaAbilities(server, z);
await server.connect(new StdioServerTransport());
void extensions.refresh().catch(() => {});
const stopExtensions = extensions.watch();
const integrationFile = path.join(local, 'qq-integration.json');
fs.watchFile(integrationFile, { persistent: false, interval: 350 }, refreshQqIntegration);
refreshQqIntegration();
server.server.onclose = () => {
  fs.unwatchFile(integrationFile, refreshQqIntegration);
  stopExtensions();
};
