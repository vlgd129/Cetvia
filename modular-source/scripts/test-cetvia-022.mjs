import { createHash, randomUUID } from 'node:crypto';
import { open, realpath, lstat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import external from '../electron/cetvia-external-send.cjs';

const { createExternalSender, readExternalAccess, readExternalImage } = external;
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const USAGE = [
  'Cetvia 0.2.2 外部桥接图文验收',
  '不带参数时运行本机模拟测试（源码目录）。',
  '--check --origin http://127.0.0.1:端口 --expected-self QQ (--peer QQ | --group 群号) --image 文件',
  ' --bridge-config config.json 或 --console-token-file 控制台令牌文件',
  '--send 另外要求 --expected-sha256 64位SHA256 和 --receipt-file 全新收据文件。',
  '发送图片时用 --local Cetvia安装目录下的local，桥接要求说明时用 --text-file 说明文字文件。',
].join('\n');
const OPTION = Object.freeze({
  help: { type: 'boolean' }, simulate: { type: 'boolean' }, check: { type: 'boolean' }, send: { type: 'boolean' },
  origin: { type: 'string' }, local: { type: 'string' }, 'bridge-config': { type: 'string' },
  'console-token-file': { type: 'string' }, 'expected-self': { type: 'string' },
  peer: { type: 'string' }, group: { type: 'string' }, image: { type: 'string' }, 'text-file': { type: 'string' },
  'expected-sha256': { type: 'string' }, 'receipt-file': { type: 'string' }, 'request-id': { type: 'string' },
});
const fatal = code => Object.assign(new Error(code), { code });

function argumentPath(file) {
  if (file === undefined) return undefined;
  if (typeof file !== 'string' || !file.trim() || /^[\\/]{2}/.test(file) || /[\x00-\x1f\x7f]/.test(file)) {
    throw fatal('CETVIA_CLI_INPUT_INVALID');
  }
  return path.resolve(file);
}

async function readCaption(file) {
  if (!file) return '';
  const name = argumentPath(file);
  const stat = await lstat(name, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 8192 || path.relative(name, await realpath(name))) {
    throw fatal('CETVIA_CLI_INPUT_INVALID');
  }
  const handle = await open(name, 'r');
  try {
    const before = await handle.stat({ bigint: true });
    if (before.size !== stat.size || before.dev !== stat.dev || before.ino !== stat.ino ||
        before.mtimeNs !== stat.mtimeNs || !before.isFile() || before.nlink !== 1n) throw fatal('CETVIA_CLI_INPUT_INVALID');
    const data = Buffer.alloc(8193);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    const after = await handle.stat({ bigint: true });
    if (BigInt(bytesRead) !== stat.size || before.size !== after.size || before.mtimeNs !== after.mtimeNs) {
      throw fatal('CETVIA_CLI_INPUT_INVALID');
    }
    return new TextDecoder('utf8', { fatal: true }).decode(data.subarray(0, bytesRead)).replace(/^\uFEFF/, '');
  } finally {
    await handle.close();
  }
}

async function claimReceipt(file, report) {
  const resolved = argumentPath(file);
  const parent = path.dirname(resolved);
  if (path.extname(resolved).toLowerCase() !== '.jsonl' ||
      !(await lstat(parent)).isDirectory() || path.relative(parent, await realpath(parent))) {
    throw fatal('CETVIA_CLI_RECEIPT_PATH_INVALID');
  }
  let receipt;
  try { receipt = await open(resolved, 'wx', 0o600); }
  catch (error) {
    throw fatal(error.code === 'EEXIST' ? 'CETVIA_CLI_ALREADY_CLAIMED' : 'CETVIA_CLI_RECEIPT_PATH_INVALID');
  }
  try {
    await receipt.writeFile(JSON.stringify(report) + '\n');
    await receipt.sync();
    return receipt;
  } catch {
    await receipt.close();
    throw fatal('CETVIA_CLI_RECEIPT_WRITE_FAILED');
  }
}

function simulate() {
  const test = path.join(ROOT, 'tests', 'cetvia-external-send.test.cjs');
  if (!existsSync(test)) {
    console.log(JSON.stringify({ status: 'no-action', code: 'CETVIA_CLI_FIXTURE_NOT_INSTALLED' }));
    return;
  }
  const result = spawnSync(process.execPath, ['--test', test], { windowsHide: true, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}

async function main() {
  let values;
  try { ({ values } = parseArgs({ options: OPTION })); }
  catch { throw fatal('CETVIA_CLI_INPUT_INVALID'); }
  if (values.help) { console.log(USAGE); return; }
  if (values.simulate || process.argv.length === 2) {
    if (values.simulate && Object.keys(values).length > 1) throw fatal('CETVIA_CLI_INPUT_INVALID');
    simulate();
    return;
  }
  if (values.check === values.send || !(values.check || values.send) ||
      Boolean(values.peer) === Boolean(values.group) || !values['expected-self'] ||
      (!values.image && !values['text-file']) ||
      (values.send && (!values['receipt-file'] || (values.image && !/^[a-f0-9]{64}$/i.test(values['expected-sha256'] ?? ''))))) {
    throw fatal('CETVIA_CLI_INPUT_INVALID');
  }
  const kind = values.peer ? 'private' : 'group';
  const targetId = values.peer ?? values.group;
  const expectedSelf = values['expected-self'];
  const image = values.image ? await readExternalImage(argumentPath(values.image)) : null;
  const sha256 = image ? createHash('sha256').update(image.bytes).digest('hex') : null;
  if (values['expected-sha256'] && (!sha256 || sha256 !== values['expected-sha256'].toLowerCase())) {
    throw fatal('CETVIA_CLI_IMAGE_HASH_MISMATCH');
  }
  const text = await readCaption(values['text-file']);
  const requestId = values['request-id'] ?? randomUUID();
  const local = argumentPath(values.local) ?? (existsSync(path.join(ROOT, 'local')) ? path.join(ROOT, 'local') : undefined);
  const access = await readExternalAccess({
    local, fallbackOrigin: values.origin, configFile: argumentPath(values['bridge-config']),
    consoleTokenFile: argumentPath(values['console-token-file']),
    expectedSelf,
  });
  // A single explicit CLI destination is sufficient when no target list was configured.
  // If a local allowlist exists, the CLI cannot extend it.
  const field = kind === 'private' ? 'privateTargets' : 'groupTargets';
  if (access[field].length === 0) access[field] = [targetId];
  const sender = createExternalSender({
    getAccess: async () => access,
    localMediaDir: local ? path.join(local, 'media-outbox') : undefined,
  });
  const submission = { kind, targetId, expectedSelf, text, requestId, ...(image ? { bytes: image.bytes } : {}) };
  const preflight = await sender.check(submission);
  if (!values.send || preflight.status !== 'ready') {
    console.log(JSON.stringify({ ...preflight, sent: false, ...(sha256 ? { sha256, bytes: image.bytes.length } : {}) }));
    if (preflight.status !== 'ready') process.exitCode = 2;
    return;
  }
  const receipt = await claimReceipt(values['receipt-file'], {
    state: 'claimed', requestId, kind, targetId, expectedSelf, imageSha256: sha256, at: new Date().toISOString(),
  });
  try {
    const result = await sender.send(submission);
    const finished = { ...result, requestId, imageSha256: sha256, at: new Date().toISOString() };
    await receipt.writeFile(JSON.stringify(finished) + '\n');
    await receipt.sync();
    console.log(JSON.stringify(finished));
    process.exitCode = result.status === 'confirmed' && result.serverConfirmed ? 0 : 2;
  } finally {
    await receipt.close();
  }
}

try { await main(); }
catch (error) {
  const code = typeof error?.code === 'string' && /^CETVIA_[A-Z0-9_]{1,72}$/.test(error.code)
    ? error.code : 'CETVIA_CLI_FAILED';
  console.log(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 2;
}
