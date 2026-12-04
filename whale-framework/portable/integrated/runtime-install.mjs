import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const dshBin = 'node_modules/@deepseek-ai/dsh/lib/bin.js';
const marker = '.cetvia-layer-sha256';
const version = '0.2.2-rc.5';

async function directoryAt(directory) {
  const stat = await lstat(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return false;
  if (!stat.isDirectory() || path.relative(directory, await realpath(directory))) throw new Error('DSH_RUNTIME_PATH_INVALID');
  return true;
}

async function plainFile(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, await realpath(file))) throw new Error('DSH_RUNTIME_PATH_INVALID');
  return stat;
}

async function verifiedLayer(file, hash, signal) {
  await plainFile(file);
  const handle = await open(file, 'r');
  try {
    const digest = createHash('sha256');
    for await (const chunk of handle.createReadStream({ signal, autoClose: false })) digest.update(chunk);
    if (digest.digest('hex') !== hash) throw new Error('DSH_RUNTIME_LAYER_DAMAGED');
  } finally { await handle.close(); }
}

async function extract(file, destination, signal) {
  const tar = path.join(process.env.SystemRoot || process.env.SYSTEMROOT, 'System32', 'tar.exe');
  const child = spawn(tar, ['-xf', file, '-C', destination], {
    cwd: destination, stdio: 'ignore', windowsHide: true, signal
  });
  let failed = false;
  child.on('error', () => { failed = true; });
  const code = await new Promise(resolve => child.once('close', resolve));
  signal.throwIfAborted();
  if (failed || code !== 0) throw new Error('DSH_RUNTIME_EXTRACT_FAILED');
}

export async function installDshRuntime({ root, local, signal, onExtract }) {
  const manifestFile = path.join(root, 'runtime', 'dsh-layer.json');
  if ((await plainFile(manifestFile)).size > 1024) throw new Error('DSH_RUNTIME_LAYER_INVALID');
  const layer = JSON.parse(await readFile(manifestFile, 'utf8'));
  if (layer?.version !== version || !/^[a-f0-9]{64}$/.test(layer?.sha256 ?? '')) throw new Error('DSH_RUNTIME_LAYER_INVALID');
  if (layer.layout === 'expanded') {
    const installed = path.join(root, 'runtime', 'dsh-runtime-' + layer.sha256.slice(0, 16));
    if (!await directoryAt(installed)) throw new Error('DSH_RUNTIME_INSTALL_INVALID');
    const receipt = path.join(installed, marker);
    if ((await plainFile(receipt)).size !== 64 || await readFile(receipt, 'utf8') !== layer.sha256) {
      throw new Error('DSH_RUNTIME_INSTALL_INVALID');
    }
    const cli = path.join(installed, dshBin);
    await plainFile(cli);
    return cli;
  }
  if (layer.layout !== undefined) throw new Error('DSH_RUNTIME_LAYER_INVALID');
  const destination = path.join(local, 'dsh-runtime-' + layer.sha256.slice(0, 16));
  if (await directoryAt(destination)) {
    const receipt = path.join(destination, marker);
    if ((await plainFile(receipt)).size === 64 && await readFile(receipt, 'utf8') === layer.sha256) {
      const cli = path.join(destination, dshBin);
      await plainFile(cli);
      return cli;
    }
    throw new Error('DSH_RUNTIME_INSTALL_INVALID');
  }
  const archive = path.join(root, 'runtime', 'dsh-win-x64.tar.gz');
  signal.throwIfAborted();
  await verifiedLayer(archive, layer.sha256, signal);
  const stage = path.join(local, '.dsh-install-' + randomBytes(16).toString('hex'));
  if (path.dirname(stage) !== local || !await directoryAt(local)) throw new Error('DSH_RUNTIME_PATH_INVALID');
  await mkdir(stage);
  try {
    onExtract?.();
    await extract(archive, stage, signal);
    await plainFile(path.join(stage, dshBin));
    await writeFile(path.join(stage, marker), layer.sha256, { flag: 'wx', mode: 0o600 });
    await rename(stage, destination);
  } catch (error) {
    // Keep partial extraction off the active path even if cleanup is interrupted.
    const actual = await realpath(stage).catch(() => null);
    if (actual && !path.relative(stage, actual) && path.dirname(actual) === local) {
      await rm(stage, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
    throw error;
  }
  return path.join(destination, dshBin);
}
