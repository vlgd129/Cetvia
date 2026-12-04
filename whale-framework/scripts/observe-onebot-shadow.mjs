// Two read-only subscribers to the same existing OneBot gateway. Neither is
// attached to the bridge's agent handlers, memory, send queue or other tools.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OneBotClient, isReadOnlyOneBotAction } from '../src/channels/onebot-client.mjs';
import { ShadowComparison, createObserverFilter } from '../src/channels/shadow-comparison.mjs';

const [bridgeRoot, outputFile, secondsInput = '40'] = process.argv.slice(2);
const seconds = Number(secondsInput);
if (!bridgeRoot || !outputFile || !path.isAbsolute(outputFile) || !Number.isInteger(seconds) || seconds < 5 || seconds > 60) {
  throw Error('用法：node scripts/observe-onebot-shadow.mjs 桥接目录 报告绝对路径 时长秒数(5~60)');
}
if (fs.existsSync(outputFile)) throw Error('报告文件已存在，拒绝覆盖');
// The CLI writes only one new report. It must not be placed in the live install.
const outputPath = path.join(fs.realpathSync.native(path.dirname(outputFile)), path.basename(outputFile));
const relativeOutput = path.relative(fs.realpathSync.native(bridgeRoot), outputPath);
if (!relativeOutput.startsWith('..' + path.sep) && relativeOutput !== '..' && !path.isAbsolute(relativeOutput)) throw Error('报告必须保存在正式目录以外');
const startedAt = new Date().toISOString();
let native, legacy, report, timer, finishObservation;
let blocked = 0, legacyErrors = 0;
let interrupted = false, closing = false, transportLost = false;
let stage = 'load-config';
const shutdown = () => { closing = true; native?.stop(); try { legacy?.close(); } catch {} };
const onSignal = () => { interrupted = true; finishObservation?.(); shutdown(); process.exitCode = 130; };
process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal);
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(bridgeRoot, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  stage = 'discover';
  const { discoverSnowLumaConnection } = await import(pathToFileURL(path.join(bridgeRoot, 'src/snowluma-conn.js')).href);
  const discovered = await discoverSnowLumaConnection({ cfg, timeoutMs: 4000 });
  if (interrupted) throw Error('INTERRUPTED');
  if (!discovered.ok || !discovered.self?.user_id) throw Error('CONNECTION_DISCOVERY_FAILED');
  const expected = String(discovered.self.user_id);
  const url = discovered.wsUrl || cfg.snowluma?.wsUrl;
  const accessToken = discovered.wsToken ?? cfg.snowluma?.accessToken;
  const compare = new ShadowComparison({ expectedSelfId: expected, filter: createObserverFilter(cfg) });
  stage = 'load-sdk';
  // Load the installed legacy adapter through ESM. Its SDK package exposes an
  // import-only entry, so CommonJS require.resolve cannot resolve it reliably.
  const { SnowLumaAdapter: LegacyClient } = await import(pathToFileURL(path.join(bridgeRoot, 'src/adapter/snowluma.js')).href);
  legacy = new LegacyClient({ url, accessToken, reconnect: false });
  const request = legacy.request.bind(legacy);
  legacy.request = (action, ...args) => {
    if (!isReadOnlyOneBotAction(action, { snowlumaReadExtensions: false })) { blocked++; return Promise.reject(Error('READ_ONLY')); }
    return request(action, ...args);
  };
  legacy.on('error', () => { if (!closing) { legacyErrors++; transportLost = true; finishObservation?.(); } });
  legacy.on('close', () => { if (!closing) { transportLost = true; finishObservation?.(); } });
  legacy.onEvent(packet => compare.observe('legacy', packet));
  native = new OneBotClient({ connection: () => ({ url, accessToken }), expectedSelfId: expected, readOnly: true, reconnect: false });
  native.on('close', () => { if (!closing) { transportLost = true; finishObservation?.(); } });
  native.on('event', packet => compare.observe('native', packet));
  stage = 'connect';
  await Promise.all([native.start(), legacy.connect()]);
  stage = 'identity';
  const [nativeLogin, legacyLogin] = await Promise.all([native.call('get_login_info'), legacy.getLoginInfo()]);
  if (String(nativeLogin?.user_id) !== expected || String(legacyLogin?.user_id) !== expected) throw Error('ACCOUNT_MISMATCH');
  stage = 'status';
  const [nativeStatus, legacyStatus] = await Promise.all([native.call('get_status'), legacy.getStatus()]);
  const statusFieldsValid = [nativeStatus?.online, nativeStatus?.good, legacyStatus?.online, legacyStatus?.good].every(value => typeof value === 'boolean');
  const queryParity = { accountMatched: true, statusFieldsValid, onlineMatched: nativeStatus?.online === legacyStatus?.online,
    goodMatched: nativeStatus?.good === legacyStatus?.good };
  stage = 'observe';
  if (!transportLost && !interrupted) await new Promise(resolve => { finishObservation = resolve; timer = setTimeout(resolve, seconds * 1000); });
  report = { startedAt, completedAt: new Date().toISOString(), observationSeconds: seconds,
    mode: 'read-only-shadow', sameGateway: true, independentNativeClient: true,
    queryParity, legacyErrors, writeAttemptsBlocked: blocked, nativeHealth: native.health(), comparison: compare.summary(),
    interrupted, transportLost, productionBridgeSwitched: false, containsMessageTextOrCredentials: false };
  if (interrupted) process.exitCode = 130;
  else if (!native.isConnected || native.health().invalidFrames || transportLost || legacyErrors || !queryParity.statusFieldsValid || !queryParity.onlineMatched || !queryParity.goodMatched || report.comparison.trafficVerdict === 'differences-or-invalid-samples') process.exitCode = 2;
} catch (failure) {
  // Never print exception messages from SDK/discovery: they may contain tokens.
  const allowedCodes = new Set(['CONNECTION_DISCOVERY_FAILED', 'ACCOUNT_MISMATCH', 'READ_ONLY', 'CONNECT_FAILED', 'SOCKET_ERROR', 'CONNECT_TIMEOUT', 'REQUEST_TIMEOUT', 'NOT_CONNECTED', 'DISCONNECTED', 'STOPPED', 'API_REJECTED', 'INTERRUPTED', 'EACCES', 'EPERM', 'ENOENT']);
  const code = typeof failure?.code === 'string' && /^[A-Z][A-Z0-9_]{0,50}$/.test(failure.code) ? failure.code : allowedCodes.has(failure?.message) ? failure.message : 'OBSERVER_FAILED';
  report = { startedAt, completedAt: new Date().toISOString(), status: interrupted ? 'observation-interrupted' : 'observation-failed', code, stage,
    errorType: failure instanceof TypeError ? 'TypeError' : 'Error', mode: 'read-only-shadow',
    containsMessageTextOrCredentials: false, productionBridgeSwitched: false };
  process.exitCode = interrupted ? 130 : 1;
} finally {
  clearTimeout(timer); shutdown();
  process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);
}
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
