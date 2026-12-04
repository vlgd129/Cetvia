import { readFile, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startChatServer } from './server.mjs';
import { createDshDialogue } from './dialogue.mjs';

const local = fileURLToPath(new URL('../../local/', import.meta.url));
let server, stopping;

async function settings() {
  const file = path.join(local, 'chat-config.json');
  const stat = await lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return {};
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192 ||
      path.relative(file, await realpath(file))) throw new Error('CHAT_CONFIG_INVALID');
  const value = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(field => !['baseUrl', 'bridgeConfig', 'tokenFile', 'ownerQQ', 'historyFile'].includes(field)) ||
      Object.values(value).some(field => typeof field !== 'string')) throw new Error('CHAT_CONFIG_INVALID');
  return value;
}

function shutdown() {
  stopping ??= (async () => {
    await server?.close();
    if (process.connected) process.disconnect();
  })();
  return stopping;
}

try {
  const code = process.env.WHALE_CHAT_UNLOCK_CODE;
  delete process.env.WHALE_CHAT_UNLOCK_CODE;
  const file = await settings();
  const dialogue = createDshDialogue({
    baseUrl: process.env.WC_BRIDGE_URL || file.baseUrl,
    bridgeConfig: process.env.WC_BRIDGE_CONFIG || file.bridgeConfig,
    tokenFile: process.env.WC_BRIDGE_TOKEN || file.tokenFile,
    ownerQQ: process.env.WC_OWNER_QQ || file.ownerQQ,
    historyFile: process.env.WC_CHAT_HISTORY || file.historyFile
  });
  server = await startChatServer({ code, dialogue });
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  process.once('disconnect', shutdown);
  process.on('message', command => { if (command === 'stop') void shutdown(); });
  console.log(JSON.stringify({ status: 'ready', url: server.url }));
} catch (error) {
  const code = ['EADDRINUSE', 'CHAT_CONFIG_INVALID', 'CHAT_NOT_CONFIGURED'].includes(error?.message) ? error.message
    : error?.code === 'EADDRINUSE' ? 'EADDRINUSE' : 'CHAT_START_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
  await shutdown();
}
