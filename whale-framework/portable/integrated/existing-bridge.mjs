import os from 'node:os';
import path from 'node:path';
import { createDshDialogue } from '../chat/dialogue.mjs';

function notConfigured() {
  return Object.assign(new Error('CHAT_NOT_CONFIGURED'), { code: 'CHAT_NOT_CONFIGURED' });
}

export function createExistingBridgeDialogue(config = {}, hooks = {}) {
  const { origin, bridgeConfig, key,
    chatLog = path.join(os.homedir(), '.dsh', 'see-now', 'chat.jsonl') } = config;
  if (typeof origin !== 'string' || typeof bridgeConfig !== 'string' ||
      typeof chatLog !== 'string' || path.basename(bridgeConfig).toLowerCase() !== 'config.json' ||
      path.basename(chatLog).toLowerCase() !== 'chat.jsonl') throw notConfigured();

  const dialogue = createDshDialogue({
    baseUrl: origin, bridgeConfig, key, historyFile: chatLog, existingBridge: true,
  }, hooks);
  return {
    async state() {
      return { ...await dialogue.state(), setupReady: false };
    },
    send: dialogue.send,
    stickerAccess: dialogue.stickerAccess,
    close: dialogue.close,
  };
}
