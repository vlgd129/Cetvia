import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

export const pairingDirectory = path.join(process.env.CETVIA_BRIDGE_ROOT || path.join(os.homedir(), '.cetvia', 'bridge'), 'pairing');

async function checkDirectory(dir) {
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(dir, await realpath(dir))) {
    throw Error('配对目录无效。');
  }
}

async function readRegular(file, limit) {
  const before = await lstat(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > limit || path.relative(file, await realpath(file))) {
    throw Error('配对文件无效。');
  }
  const handle = await open(file, 'r');
  try {
    const after = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || after.ino !== before.ino || after.dev !== before.dev || after.size > limit) {
      throw Error('配对文件已变化。');
    }
    const bytes = Buffer.alloc(after.size + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== after.size) throw Error('配对文件读取不完整。');
    return bytes.toString('utf8', 0, bytesRead);
  } finally { await handle.close(); }
}

async function remove(file) {
  await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
}

async function publish(file, body) {
  const temp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify(body), { flag: 'wx', mode: 0o600 });
  try { await rename(temp, file); }
  finally { await remove(temp); }
}

async function identity(directory, create = false) {
  const file = path.join(directory, 'identity.pem');
  await checkDirectory(path.dirname(directory));
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  await checkDirectory(directory);
  let pem;
  try { pem = await readRegular(file, 1024); }
  catch (error) {
    if (!create || error.code !== 'ENOENT') throw error;
    const { privateKey } = generateKeyPairSync('ed25519');
    await writeFile(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
    pem = await readRegular(file, 1024);
  }
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw Error('本机配对身份无效。');
  return key;
}

export async function requestPairing(directory = pairingDirectory) {
  const publicKey = createPublicKey(await identity(directory, true));
  await publish(path.join(directory, 'request.json'), {
    version: 1, id: randomUUID(), createdAt: Date.now(), publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  });
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
}

export async function pairedCall(method, payload, { signal, directory = pairingDirectory } = {}) {
  signal?.throwIfAborted();
  const privateKey = await identity(directory);
  const requests = path.join(directory, 'requests');
  const responses = path.join(directory, 'responses');
  await Promise.all([checkDirectory(requests), checkDirectory(responses)]);
  const id = randomUUID();
  const createdAt = Date.now();
  const signature = sign(null, Buffer.from(JSON.stringify([1, id, createdAt, method, payload])), privateKey).toString('base64');
  const input = path.join(requests, id + '.json');
  const output = path.join(responses, id + '.json');
  const deadline = createdAt + 10_000;
  await publish(input, { version: 1, id, createdAt, method, payload, signature });
  try {
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      let raw;
      try { raw = await readRegular(output, 2 * 1024 * 1024); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (raw !== undefined) {
        const result = JSON.parse(raw);
        if (result.id !== id) throw Error('配对响应与请求不符。');
        if (result.ok !== true) {
          const code = /^[A-Z_]{2,60}$/.test(result.code) ? result.code : 'DSH_PAIRING_DENIED';
          throw Object.assign(Error(code), { code });
        }
        return result.value;
      }
      await delay(100, undefined, { signal });
    }
    throw Object.assign(Error('DSH_PAIRING_TIMEOUT'), { code: 'DSH_PAIRING_TIMEOUT' });
  } finally { await Promise.all([remove(input), remove(output)]); }
}
