import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const disallowedPorts = new Set([3000, 3001, 3100, 3108, 3220, 3222, 3332, 3333, 3335, 5099, 5100]);
const configError = () => Object.assign(new Error('CETVIA_CONFIG_INVALID'), { code: 'CETVIA_CONFIG_INVALID' });
const isDrivePath = value => typeof value === 'string' && /^[a-z]:[\\/]/i.test(value);
const existingMode = 'existing-bridge';
const bundledMode = 'bundled-dsh';

function validateExistingBridge(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).some(key => !['origin', 'bridgeConfig', 'chatLog', 'key'].includes(key))) throw configError();
  const { origin, bridgeConfig, chatLog, key } = value;
  const match = typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(origin);
  const port = match && Number(match[1]);
  if (!port || port < 1024 || port > 65535 || port === 3335 || !isDrivePath(bridgeConfig) ||
      (chatLog !== undefined && !isDrivePath(chatLog)) ||
      (key !== undefined && (typeof key !== 'string' || !/^private:[1-9]\d{0,15}$/.test(key)))) throw configError();
  const log = path.resolve(chatLog ?? path.join(os.homedir(), '.dsh', 'see-now', 'chat.jsonl'));
  // This mode may open exactly the named chat log. Persona and database paths are not inputs.
  if (path.basename(log).toLowerCase() !== 'chat.jsonl' || path.basename(bridgeConfig).toLowerCase() !== 'config.json') {
    throw configError();
  }
  return { origin: 'http://127.0.0.1:' + port, bridgeConfig: path.resolve(bridgeConfig), chatLog: log, ...(key ? { key } : {}) };
}

export async function plainConfigFile(file) {
  const stat = await lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || path.relative(file, await realpath(file)))) {
    throw configError();
  }
  return stat;
}

export async function readSettings(local) {
  const file = path.join(local, 'cetvia-config.json');
  if (!await plainConfigFile(file)) return { mode: bundledMode, dshPort: 3334, identity: null };
  let config;
  try { config = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw configError(); }
  if (!config || Array.isArray(config) || typeof config !== 'object' ||
      Object.keys(config).some(key => !['mode', 'dshPort', 'identity', 'existingBridge'].includes(key))) throw configError();
  if (config.identity != null) throw configError();
  const mode = config.mode ?? bundledMode;
  if (mode === existingMode) {
    return { mode, existingBridge: validateExistingBridge(config.existingBridge), identity: null };
  }
  if (mode !== bundledMode || config.existingBridge !== undefined) throw configError();
  const dshPort = config.dshPort === undefined ? 3334 : config.dshPort;
  if (!Number.isInteger(dshPort) || dshPort < 1024 || dshPort > 65535 || disallowedPorts.has(dshPort)) throw configError();
  return { mode, dshPort, identity: null };
}

export async function writeSettings(local, settings) {
  if (!isDrivePath(local) || path.basename(local).toLowerCase() !== 'local' ||
      path.relative(path.dirname(local), await realpath(path.dirname(local)))) throw configError();
  await mkdir(local, { recursive: true });
  if (!(await lstat(local)).isDirectory() || path.relative(local, await realpath(local))) throw configError();
  const file = path.join(local, 'cetvia-config.json');
  await plainConfigFile(file);
  const temp = path.join(local, '.cetvia-config-' + randomBytes(12).toString('hex'));
  await writeFile(temp, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try { await rename(temp, file); }
  finally { await unlink(temp).catch(() => {}); }
}
