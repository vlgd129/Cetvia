import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';

const scripts = fileURLToPath(new URL('./', import.meta.url));
const names = new Set([
  'WHALE_ONEBOT_WS_URL', 'WHALE_ONEBOT_WS_TOKEN', 'WHALE_ONEBOT_SELF_ID', 'WHALE_ONEBOT_PROVIDER',
  'WHALE_ONEBOT_EXPECT_APP', 'WHALE_QQ_HTTP_TOKEN', 'WHALE_QQ_BACKEND_PRIVATE_ID', 'WHALE_QQ_BACKEND_GROUP_ID'
]);

function fail(code) { throw new Error(code); }

async function inputs() {
  const { values } = parseArgs({ options: {
    config: { type: 'string' }, baseline: { type: 'string' }, 'allow-current-provider': { type: 'boolean' }
  } });
  if (![values.config, values.baseline].every(file => typeof file === 'string' && path.isAbsolute(file) &&
      !file.startsWith('\\\\') && !file.startsWith('//'))) fail('LOCAL_CONFIG_AND_BASELINE_REQUIRED');
  const stat = await fs.lstat(values.config);
  if (!stat.isFile() || stat.size > 32768 || stat.isSymbolicLink()) fail('INVALID_LOCAL_CONFIG');
  const config = parseEnv((await fs.readFile(values.config, 'utf8')).replace(/^\uFEFF/, ''));
  if (Object.keys(config).some(key => !names.has(key))) fail('UNKNOWN_LOCAL_CONFIG_KEY');
  if (![...names].every(key => typeof config[key] === 'string' && config[key].trim())) fail('INCOMPLETE_LOCAL_CONFIG');
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(config.WHALE_ONEBOT_PROVIDER) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,63}$/.test(config.WHALE_ONEBOT_EXPECT_APP)) fail('INVALID_PROVIDER_IDENTITY');
  const currentProvider = config.WHALE_ONEBOT_PROVIDER === 'snowluma' || /^snowluma$/i.test(config.WHALE_ONEBOT_EXPECT_APP);
  if (currentProvider && !values['allow-current-provider']) fail('CURRENT_PROVIDER_NOT_INDEPENDENT');
  if (!/^[a-zA-Z0-9._~-]{16,256}$/.test(config.WHALE_QQ_HTTP_TOKEN) ||
      config.WHALE_QQ_HTTP_TOKEN === config.WHALE_ONEBOT_WS_TOKEN) fail('INDEPENDENT_LOCAL_TOKEN_REQUIRED');

  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(WHALE_|NODE_OPTIONS$|NODE_PATH$|NODE_V8_COVERAGE$|NODE_COMPILE_CACHE$)/i.test(key)) delete env[key];
  }
  return { env: { ...env, ...config, WHALE_QQ_HTTP_PORT: '0' }, baseline: values.baseline, currentProvider };
}

function launch(script, args, env) {
  const child = spawn(process.execPath, [path.join(scripts, script), ...args], { env, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', overflow = false;
  const limit = 128 * 1024;
  const done = new Promise(resolve => {
    child.stdout.setEncoding('utf8').on('data', part => {
      stdout += part;
      if (stdout.length > limit) { overflow = true; child.kill(); }
    });
    child.stderr.setEncoding('utf8').on('data', part => {
      stderr += part;
      if (stderr.length > limit) { overflow = true; child.kill(); }
    });
    child.once('error', () => resolve({ code: null, output: '', overflow }));
    child.once('close', code => resolve({ code, output: stdout || stderr, overflow }));
  });
  return { child, done };
}

function checkedReport(result) {
  if (result.overflow || result.code === null) fail('CHECK_PROCESS_FAILED');
  try { return JSON.parse(result.output); } catch { fail('INVALID_CHECK_REPORT'); }
}

async function finish(process, timeoutMs) {
  const timer = setTimeout(() => process.child.kill(), timeoutMs);
  try { return await process.done; } finally { clearTimeout(timer); }
}

async function waitForReadGateway(url, accessToken, signal) {
  while (!signal.aborted) {
    const health = await fetch(new URL('/healthz', url), {
      headers: { authorization: 'Bearer ' + accessToken }, redirect: 'error', signal
    }).then(response => response.json()).catch(() => null);
    const state = health?.data;
    if (state?.upstreamConnected === true && state.upstreamVerified === true) return true;
    if (state?.integrations?.verification?.stopped === true) return false;
    await delay(250, undefined, { signal }).catch(() => {});
  }
  return false;
}

async function startReadGateway(env) {
  const gateway = launch('start-qq-read-http.mjs', [], env);
  const { child, done } = gateway;
  const startup = new AbortController();
  const timer = setTimeout(() => { startup.abort(); child.kill(); }, 35000);
  void done.then(() => startup.abort());
  try {
    const ready = await Promise.race([
      new Promise(resolve => {
        let lines = '';
        child.stdout.on('data', part => {
          lines += part;
          const end = lines.indexOf('\n');
          if (end < 0) return;
          try { resolve(JSON.parse(lines.slice(0, end))); } catch { resolve(null); }
        });
      }),
      done.then(() => null)
    ]);
    if (!['ready', 'listening'].includes(ready?.status) || ready.sendingConfigured !== false ||
        ready?.voiceTranscriptionConfigured || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(ready?.url ?? '')) {
      fail('READ_GATEWAY_NOT_READY');
    }
    if (!await waitForReadGateway(ready.url, env.WHALE_QQ_HTTP_TOKEN, startup.signal)) fail('READ_GATEWAY_NOT_READY');
    return { ...gateway, url: ready.url };
  } catch (error) {
    child.kill();
    await done;
    throw error;
  } finally { clearTimeout(timer); }
}

function emit(report, exitCode) {
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = exitCode;
}

const evidence = { productionSwitched: false, liveSendVerified: false, mediaDeliveryVerified: false };
let gateway;
try {
  const settings = await inputs();
  const report = { status: 'blocked', readOnly: true, providerMode: settings.currentProvider ? 'current-provider' : 'independent-candidate', ...evidence };
  const probe = await finish(launch('probe-qq-backend.mjs', ['--baseline', settings.baseline, '--require-match'], settings.env), 90000);
  report.backend = checkedReport(probe);
  if (probe.code !== 0 || report.backend.status !== 'ready') {
    emit(report, probe.code === 2 ? 2 : 1);
  } else {
    gateway = await startReadGateway(settings.env);
    const health = await finish(launch('check-qq-acceptance.mjs', [],
      { ...settings.env, WHALE_QQ_ACCEPT_HTTP_URL: gateway.url }), 30000);
    report.gateway = checkedReport(health);
    if (health.code === 0 && report.gateway.status === 'ready') {
      report.status = 'read-only-ready';
      emit(report, 0);
    } else emit(report, health.code === 2 ? 2 : 1);
  }
} catch (error) {
  const code = /^[A-Z][A-Z0-9_]{0,63}$/.test(error?.message ?? '') ? error.message : 'DEPLOYMENT_CHECK_FAILED';
  emit({ status: 'failed', code, readOnly: true, ...evidence }, 1);
} finally {
  if (gateway) {
    gateway.child.kill();
    await gateway.done;
  }
}
