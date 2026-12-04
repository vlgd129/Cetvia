import { randomBytes } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startChatServer } from '../chat/server.mjs';
import { createChatStickers } from '../chat/sticker-delivery.mjs';
import { createCetviaDialogue } from './dialogue.mjs';
import { createDshClient } from './dsh.mjs';
import { createExistingBridgeDialogue } from './existing-bridge.mjs';
import { clearLoginReceipt, writeLoginReceipt } from './login-receipt.mjs';
import { profilePatch, presetId, presetName, presetDocument } from './profile.mjs';
import { installDshRuntime } from './runtime-install.mjs';
import { startDshRuntime } from './runtime.mjs';
import { plainConfigFile, readSettings } from './settings.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const local = path.join(root, 'local');
async function writePatch() {
  const patchPath = path.join(local, 'cetvia-dsh-patch.yaml');
  await plainConfigFile(patchPath);
  const temp = path.join(local, '.dsh-patch-' + randomBytes(12).toString('hex'));
  await writeFile(temp, profilePatch(), { flag: 'wx', mode: 0o600 });
  try { await rename(temp, patchPath); }
  finally { await unlink(temp).catch(() => {}); }
  return patchPath;
}

let server, dialogue, stickers, closing;
function shutdown() {
  closing ??= (async () => {
    try { await server?.close(); await stickers?.close(); await dialogue?.close(); }
    catch { process.exitCode = 1; }
    await clearLoginReceipt(local).catch(() => { process.exitCode = 1; });
    if (process.connected) process.disconnect();
  })();
  return closing;
}

try {
  const code = process.env.WHALE_CHAT_UNLOCK_CODE;
  delete process.env.WHALE_CHAT_UNLOCK_CODE;
  await clearLoginReceipt(local);
  const { mode, dshPort, existingBridge } = await readSettings(local);
  if (mode === 'existing-bridge') dialogue = await createExistingBridgeDialogue(existingBridge);
  else dialogue = await startBundledDialogue(dshPort);
  stickers = await createChatStickers({ root, local, dialogue, mode, bundledOrigin: 'http://127.0.0.1:' + (dshPort ?? 3334) });
  server = await startChatServer({ port: 3335, code, dialogue, runtime: 'cetvia', chatMode: mode, localDirectory: local,
    stickers,
    ...(mode === 'bundled-dsh' ? { setupOrigin: 'http://127.0.0.1:' + dshPort } : {}) });
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  process.once('disconnect', shutdown);
  process.on('message', command => { if (command === 'stop') void shutdown(); });
  console.log(JSON.stringify({ status: 'ready', url: server.url, chatMode: mode }));
} catch (error) {
  const code = ['EADDRINUSE', 'CETVIA_CONFIG_INVALID', 'CHAT_LOCAL_STATE_INVALID'].includes(error?.code)
    ? error.code : 'CETVIA_START_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
  await shutdown();
}

function startBundledDialogue(dshPort) {
  return createCetviaDialogue({ local,
    async openRuntime(signal, setSetupPhase) {
      const dshBin = await installDshRuntime({ root, local, signal, onExtract: () => setSetupPhase('unpacking') });
      setSetupPhase('starting');
      const patchPath = await writePatch();
      const runtime = await startDshRuntime({ dshBin, localDirectory: local, patchPath, port: dshPort, signal, startupTimeoutMs: 180000 });
      try {
        signal.throwIfAborted();
        await writeLoginReceipt(local, runtime.loginUrl, signal);
        signal.throwIfAborted();
        void runtime.exited.then(() => clearLoginReceipt(local)).catch(() => {});
        return runtime;
      } catch (error) {
        await runtime.close();
        await clearLoginReceipt(local).catch(() => {});
        throw error;
      }
    },
    onRuntimeError(error) {
      const reason = error?.code || error?.message;
      const code = /^DSH_RUNTIME_[A-Z_]{1,40}$/.test(reason) ? reason : 'CETVIA_DSH_START_FAILED';
      console.error(JSON.stringify({ status: 'failed', code }));
    },
    createClient: runtime => createDshClient({ origin: runtime.origin, launchToken: runtime.launchToken,
      presetId, presetName, presetDocument })
  });
}
