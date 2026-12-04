import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { startDshRuntime } from './runtime.mjs';

const token = 'fixtureOnlyLaunchTokenIsNotPrivateData000000';
const origin = 'http://127.0.0.1:31341';

async function fixture(t, { version = '0.2.2-rc.5', announce, ignoreTerm = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cetvia-runtime-test-'));
  const directoryLinks = [];
  t.after(async () => {
    // Remove our directory links before their targets. Windows may otherwise
    // leave a dangling junction that recursive rm cannot lstat or remove.
    for (const file of directoryLinks) {
      await (process.platform === 'win32' ? rmdir(file) : unlink(file)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await rm(root, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 });
  });
  const install = join(root, 'fake-dsh');
  const localDirectory = join(root, 'local');
  const dshBin = join(install, 'lib', 'bin.js');
  const patchPath = join(root, 'fixture.patch.yml');
  await mkdir(join(install, 'lib'), { recursive: true });
  await writeFile(join(install, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh', version, bin: { dsh: 'lib/bin.js' }
  }));
  await writeFile(dshBin, '');
  await writeFile(patchPath, '[]');
  const calls = [];
  const signals = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = signal => {
    signals.push(signal);
    if (signal === 'SIGKILL' || !ignoreTerm) {
      child.stdout.end();
      child.stderr.end();
      queueMicrotask(() => child.emit('close', null, signal));
    }
  };
  return {
    root,
    directoryLinks,
    calls,
    signals,
    options: {
      dshBin, localDirectory, patchPath, port: 31341, startupTimeoutMs: 500,
      stopTimeoutMs: 20,
      spawnImpl: (...args) => {
        calls.push(args);
        setImmediate(() => announce ? announce(child) :
          child.stdout.write(`dsh web: ${origin}/?token=${token}\n`));
        return child;
      }
    }
  };
}

test('Cetvia starts DSH Web in a private home and keeps the launch token out of serialized state', async t => {
  const { options, calls, signals } = await fixture(t, {
    announce(child) {
      child.stdout.write(`dsh web: http://127.0.0.1:3080/?token=${token}\r\n`);
      child.stdout.write(`dsh web: ${origin}/?tok`);
      child.stdout.write(`en=${token}\r\n`);
    }
  });
  const previous = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'fixture-production-secret';
  t.after(() => {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous;
  });
  const runtime = await startDshRuntime(options);
  t.after(() => runtime.close());
  const [[executable, args, spawnOptions]] = calls;
  assert.equal(executable, process.execPath);
  assert.deepEqual(args, [
    options.dshBin, '--profile', 'web', '--patch', options.patchPath,
    '--no-open', '--host', '127.0.0.1', '--port', '31341'
  ]);
  assert.equal(spawnOptions.cwd, join(options.localDirectory, 'dsh-workspace'));
  assert.equal(spawnOptions.env.DSH_HOME, join(options.localDirectory, 'dsh-home'));
  assert.equal(spawnOptions.env.AGENTS_HOME, join(options.localDirectory, 'agents-home'));
  const user = join(options.localDirectory, 'runtime-user');
  assert.equal(spawnOptions.env.HOME, user);
  assert.equal(spawnOptions.env.USERPROFILE, user);
  assert.equal(spawnOptions.env.APPDATA, join(user, 'AppData', 'Roaming'));
  assert.equal(spawnOptions.env.LOCALAPPDATA, join(user, 'AppData', 'Local'));
  assert.equal(spawnOptions.env.TMPDIR, join(options.localDirectory, 'temp'));
  assert.equal(spawnOptions.env.TMP, spawnOptions.env.TMPDIR);
  assert.equal(spawnOptions.env.TEMP, spawnOptions.env.TMPDIR);
  assert.equal(spawnOptions.env.DEEPSEEK_API_KEY, undefined);
  assert.equal(spawnOptions.shell, false);
  assert.equal(runtime.workspaceDirectory, spawnOptions.cwd);
  assert.equal(runtime.origin, origin);
  assert.equal(runtime.launchToken, token);
  assert.equal(runtime.loginUrl, `${origin}/?token=${token}`);
  assert.ok(!JSON.stringify(runtime).includes(token));
  assert.deepEqual(await runtime.close(), { code: null, signal: 'SIGTERM' });
  await runtime.close();
  assert.deepEqual(signals, ['SIGTERM']);
});

test('Cetvia validates the CLI version and keeps a linked DSH home out of the package', async t => {
  const incompatible = await fixture(t, { version: '0.2.1' });
  await assert.rejects(startDshRuntime(incompatible.options), /兼容的 Node/);
  assert.equal(incompatible.calls.length, 0);

  const linked = await fixture(t);
  const target = join(linked.root, 'external-home');
  await mkdir(target);
  await mkdir(linked.options.localDirectory);
  await symlink(target, join(linked.options.localDirectory, 'dsh-home'),
    process.platform === 'win32' ? 'junction' : 'dir');
  linked.directoryLinks.push(join(linked.options.localDirectory, 'dsh-home'));
  await assert.rejects(startDshRuntime(linked.options), /本地独立目录/);
  assert.equal(linked.calls.length, 0);

  const linkedParent = await fixture(t);
  const outside = join(linkedParent.root, 'not-the-installation');
  const ancestor = join(linkedParent.root, 'linked-ancestor');
  await mkdir(outside);
  await symlink(outside, ancestor, process.platform === 'win32' ? 'junction' : 'dir');
  linkedParent.directoryLinks.push(ancestor);
  const localDirectory = join(ancestor, 'local');
  await assert.rejects(startDshRuntime({ ...linkedParent.options, localDirectory }), /本地独立目录/);
  assert.equal(linkedParent.calls.length, 0);
  assert.deepEqual(await readdir(outside), []);
});

test('Cetvia reports port conflicts without exposing data printed by DSH', async t => {
  const { options, signals } = await fixture(t, {
    announce(child) {
      child.stderr.write(`EADDRINUSE fixture private diagnostic ${token}\n`);
      child.emit('close', 1, null);
    }
  });
  await assert.rejects(startDshRuntime(options), {
    message: 'Cetvia 的 DSH 端口已被其他程序使用。'
  });
  assert.deepEqual(signals, []);
});

test('Cetvia stops a startup that never becomes ready and bounds its shutdown wait', async t => {
  const { options, signals } = await fixture(t, { announce() {}, ignoreTerm: true });
  await assert.rejects(startDshRuntime({ ...options, startupTimeoutMs: 20 }), /启动超时/);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});

test('Cetvia cancels in-progress startup and skips spawning when already cancelled', async t => {
  const controller = new AbortController();
  const reason = new Error('test cancelled startup');
  const { options, calls, signals } = await fixture(t, {
    announce: () => controller.abort(reason)
  });
  await assert.rejects(startDshRuntime({ ...options, signal: AbortSignal.abort(reason) }), reason);
  assert.equal(calls.length, 0);
  await assert.rejects(startDshRuntime({ ...options, signal: controller.signal }), reason);
  assert.equal(calls.length, 1);
  assert.deepEqual(signals, ['SIGTERM']);
});
