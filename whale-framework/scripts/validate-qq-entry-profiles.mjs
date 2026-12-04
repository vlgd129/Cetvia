import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

const MAX_MANIFEST_BYTES = 32 * 1024;
const NAMESPACE = /^[a-z][a-z0-9-]{0,63}$/;
const ACCOUNT = /^[1-9]\d{0,31}$/;
const DSH_URL = /^https?:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::[1-9]\d{0,4})?\/?$/i;
const WIN_PATH = /^[a-z]:[\\/]/i;
const WIN_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ENTRY_FIELDS = [
  'id', 'accountId', 'oneBotPort', 'gatewayPort', 'consolePort', 'stateDir', 'sessionNamespace', 'routeNamespace'
];

class InvalidManifest extends Error {}

function fail(code) {
  throw new InvalidManifest(code);
}

function hasFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function validPort(value) {
  return Number.isInteger(value) && value > 0 && value <= 65535;
}

function windowsPathKey(value, code) {
  if (!matches(value, WIN_PATH)) fail(code);
  const segments = value.slice(3).split(/[\\/]+/).filter(Boolean);
  if (!segments.length || segments.some(segment => /[<>:"|?*\x00-\x1f]|[. ]$/.test(segment) || WIN_DEVICE.test(segment))) fail(code);
  return [value.slice(0, 2), ...segments].join('\\').toLowerCase();
}

function overlaps(first, second) {
  return first === second || first.startsWith(second + '\\') || second.startsWith(first + '\\');
}

function dshPort(value) {
  if (!matches(value, DSH_URL)) fail('INVALID_DSH_ENDPOINT');
  let endpoint;
  try { endpoint = new URL(value); }
  catch { fail('INVALID_DSH_ENDPOINT'); }
  return Number(endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80));
}

function verifyProfiles(manifest) {
  if (!hasFields(manifest, ['schemaVersion', 'dsh', 'entries']) || manifest.schemaVersion !== 1 ||
      !Array.isArray(manifest.entries) || manifest.entries.length !== 2) fail('INVALID_QQ_ENTRY_MANIFEST');
  if (!hasFields(manifest.dsh, ['baseUrl', 'memoryPath'])) fail('INVALID_DSH_DESCRIPTOR');
  const { entries, dsh } = manifest;
  const sharedPort = dshPort(dsh.baseUrl);
  const memoryPath = windowsPathKey(dsh.memoryPath, 'INVALID_DSH_MEMORY_PATH');
  if (!memoryPath.endsWith('.db')) fail('INVALID_DSH_MEMORY_PATH');

  for (const entry of entries) {
    if (!hasFields(entry, ENTRY_FIELDS) || !matches(entry.accountId, ACCOUNT) ||
        ![entry.id, entry.sessionNamespace, entry.routeNamespace].every(value => matches(value, NAMESPACE))) {
      fail('INVALID_QQ_ENTRY_PROFILE');
    }
    if (![entry.oneBotPort, entry.gatewayPort, entry.consolePort].every(validPort)) fail('INVALID_QQ_ENTRY_PORT');
  }

  const [left, right] = entries;
  if (left.id === right.id) fail('DUPLICATE_QQ_ENTRY_ID');
  if (left.accountId === right.accountId) fail('DUPLICATE_QQ_ENTRY_ACCOUNT');
  if (left.sessionNamespace === right.sessionNamespace) fail('DUPLICATE_QQ_SESSION_NAMESPACE');
  if (left.routeNamespace === right.routeNamespace) fail('DUPLICATE_QQ_ROUTE_NAMESPACE');

  const ports = [sharedPort, ...entries.flatMap(entry => [entry.oneBotPort, entry.gatewayPort, entry.consolePort])];
  if (new Set(ports).size !== ports.length) fail('QQ_ENTRY_PORT_CONFLICT');
  const [leftState, rightState] = entries.map(entry => windowsPathKey(entry.stateDir, 'INVALID_QQ_ENTRY_STATE_PATH'));
  if (overlaps(leftState, rightState) || overlaps(leftState, memoryPath) || overlaps(rightState, memoryPath)) {
    fail('QQ_ENTRY_STATE_PATH_CONFLICT');
  }
}

async function readManifest(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /^[\\/]{2}/.test(value) ||
      (process.platform === 'win32' && !WIN_PATH.test(value))) fail('LOCAL_QQ_ENTRY_MANIFEST_REQUIRED');
  const info = await lstat(value);
  if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) fail('INVALID_QQ_ENTRY_MANIFEST_FILE');
  const localFile = await realpath(value);
  if (/^[\\/]{2}/.test(localFile)) fail('LOCAL_QQ_ENTRY_MANIFEST_REQUIRED');
  const payload = await readFile(localFile);
  if (payload.length > MAX_MANIFEST_BYTES) fail('INVALID_QQ_ENTRY_MANIFEST_FILE');
  try { return JSON.parse(payload.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { fail('INVALID_QQ_ENTRY_MANIFEST_JSON'); }
}

try {
  const { values } = parseArgs({ options: { manifest: { type: 'string' } } });
  verifyProfiles(await readManifest(values.manifest));
  console.log(JSON.stringify({ status: 'valid', configurationOnly: true, entryCount: 2, sharedDsh: true }));
} catch (error) {
  const code = error instanceof InvalidManifest ? error.message
    : typeof error?.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS_') ? 'INVALID_QQ_ENTRY_MANIFEST_OPTIONS'
      : 'QQ_ENTRY_MANIFEST_READ_FAILED';
  console.error(JSON.stringify({ status: 'invalid', configurationOnly: true, code }));
  process.exitCode = 1;
}
