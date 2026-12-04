import fs from 'node:fs';
import path from 'node:path';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { captureOneBotInbox, validateCaptureScopes } from '../src/channels/inbox-capture.mjs';
import { recoverAllHistory, recoverGroupHistory, recoverPrivateHistory } from '../src/channels/private-history.mjs';
import { Inbox } from '../src/storage/inbox.mjs';

const usage = [
  '用法：node scripts/capture-onebot-inbox.mjs --capture <绝对路径.db> [5–60 秒]',
  '看缺口：node scripts/capture-onebot-inbox.mjs --gaps <绝对路径.db> [上一页末尾编号]',
  '补读：node scripts/capture-onebot-inbox.mjs --recover-private <绝对路径.db> private:123 <缺口编号>',
  '补读：node scripts/capture-onebot-inbox.mjs --recover-group <绝对路径.db> group:456 <缺口编号>',
  '补读所有白名单会话：node scripts/capture-onebot-inbox.mjs --recover-all <绝对路径.db> <缺口编号>',
  '设置 WHALE_ONEBOT_WS_URL、WHALE_ONEBOT_SELF_ID 和 WHALE_ONEBOT_CAPTURE_SCOPES。',
  '记录范围示例：private:123,group:456。需要鉴权时设置 WHALE_ONEBOT_WS_TOKEN。',
  'WHALE_ONEBOT_PROVIDER 可指定稳定的网关标识。这个入口只接收事件并把指定会话写入本地数据库。',
].join('\n');

function config(args, env) {
  const [flag, file, value, rawGap, ...extra] = args;
  if (!['--capture', '--recover-private', '--recover-group', '--recover-all', '--gaps'].includes(flag) ||
      !file || !path.isAbsolute(file) || extra.length || path.extname(file).toLowerCase() !== '.db') {
    throw Error('INVALID_CAPTURE_ARGUMENTS');
  }
  const rawSeconds = value ?? '40';
  const seconds = /^\d{1,2}$/.test(rawSeconds) ? Number(rawSeconds) : NaN;
  if (flag === '--capture' && (rawGap !== undefined || !Number.isInteger(seconds) || seconds < 5 || seconds > 60)) {
    throw Error('INVALID_CAPTURE_DURATION');
  }
  const accountId = env.WHALE_ONEBOT_SELF_ID;
  if (typeof accountId !== 'string' || !/^[1-9][0-9]{0,31}$/.test(accountId)) throw Error('INVALID_CAPTURE_ACCOUNT');
  const parent = fs.realpathSync.native(path.dirname(file));
  const safeFile = path.join(parent, path.basename(file));
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const existing = fs.lstatSync(safeFile + suffix, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw Error('INVALID_CAPTURE_FILE');
    if (!suffix && flag !== '--capture' && !existing) throw Error('INBOX_NOT_FOUND');
  }
  const provider = env.WHALE_ONEBOT_PROVIDER || 'onebot';
  if (flag === '--gaps') {
    const afterId = /^\d+$/.test(value ?? '0') ? Number(value ?? 0) : NaN;
    if (rawGap !== undefined || !Number.isSafeInteger(afterId)) throw Error('INVALID_CAPTURE_ARGUMENTS');
    return { flag, file: safeFile, accountId, provider, afterId };
  }
  const scopes = (env.WHALE_ONEBOT_CAPTURE_SCOPES ?? '').split(',').map(scope => scope.trim());
  const allowedScopes = validateCaptureScopes(scopes);
  const recoveryKind = flag === '--recover-all' ? 'all'
    : flag === '--recover-private' ? 'private' : flag === '--recover-group' ? 'group' : null;
  const gapInput = recoveryKind === 'all' ? value : rawGap;
  const gapId = /^[1-9]\d*$/.test(gapInput ?? '') ? Number(gapInput) : NaN;
  if (recoveryKind && (!Number.isSafeInteger(gapId) ||
      (recoveryKind === 'all' ? rawGap !== undefined : !value?.startsWith(recoveryKind + ':') || !allowedScopes.has(value)))) {
    throw Error('INVALID_RECOVERY_ARGUMENTS');
  }
  let endpoint;
  try { endpoint = new URL(env.WHALE_ONEBOT_WS_URL); }
  catch { throw Error('INVALID_CAPTURE_URL'); }
  if (!['ws:', 'wss:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
    || endpoint.hash || endpoint.searchParams.has('access_token')) throw Error('INVALID_CAPTURE_URL');
  return {
    file: safeFile, accountId, scopes, durationMs: seconds * 1000, flag, recoveryKind, recoveryScope: value, gapId,
    url: endpoint.href, accessToken: env.WHALE_ONEBOT_WS_TOKEN, provider,
  };
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else {
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let inbox, client;
  try {
    const settings = config(args, process.env);
    const { file, provider, accountId, scopes, durationMs } = settings;
    inbox = new Inbox({ file, provider, accountId, readOnly: settings.flag === '--gaps' });
    let result;
    let mode;
    if (settings.flag === '--gaps') {
      mode = 'inbox-gaps';
      result = { gaps: inbox.gaps({ afterId: settings.afterId }), stats: inbox.stats() };
    } else {
      client = new OneBotClient({
        connection: () => ({ url: settings.url, accessToken: settings.accessToken }),
        expectedSelfId: accountId,
        readOnly: true,
        reconnect: settings.flag === '--capture',
      });
    }
    if (settings.recoveryKind) {
      mode = 'read-only-' + settings.recoveryKind + '-history';
      const recover = settings.recoveryKind === 'all' ? recoverAllHistory
        : settings.recoveryKind === 'group' ? recoverGroupHistory : recoverPrivateHistory;
      controller.signal.addEventListener('abort', () => client.stop(), { once: true });
      await client.start();
      result = await recover({ client, inbox, accountId, scope: settings.recoveryScope, scopes, gapId: settings.gapId, signal: controller.signal });
      if (result.status === 'unresolved') process.exitCode = 2;
    } else if (settings.flag === '--capture') {
      mode = 'read-only-inbox-capture';
      result = await captureOneBotInbox({ client, inbox, accountId, scopes, durationMs, signal: controller.signal });
    }
    console.log(JSON.stringify({ mode, ...result }, null, 2));
    if (result.status === 'interrupted') process.exitCode = controller.signal.aborted ? 130 : 2;
    if (result.status === 'failed') process.exitCode = 1;
  } catch (failure) {
    const configurationErrors = new Set([
      'INVALID_CAPTURE_ARGUMENTS', 'INVALID_CAPTURE_DURATION', 'INVALID_CAPTURE_ACCOUNT',
      'INVALID_CAPTURE_SCOPES', 'INVALID_CAPTURE_URL', 'INVALID_CAPTURE_FILE',
      'INVALID_RECOVERY_ARGUMENTS', 'INBOX_NOT_FOUND',
    ]);
    const reportableCodes = new Set(['FOREIGN_DATABASE', 'ACCOUNT_MISMATCH', 'GAP_NOT_FOUND', 'INVALID_HISTORY_ROW',
      'INVALID_HISTORY_SCOPE', 'INVALID_HISTORY_PAGE', 'INVALID_HISTORY_ORDER', 'HISTORY_SCOPE_MISMATCH',
      'API_REJECTED', 'NOT_CONNECTED', 'REQUEST_TIMEOUT', 'CONNECTION_CHANGED']);
    const code = configurationErrors.has(failure.message) ? failure.message
      : reportableCodes.has(failure.code) ? failure.code
        : 'INBOX_CAPTURE_FAILED';
    console.error(JSON.stringify(controller.signal.aborted ? { status: 'interrupted' } : { status: 'failed', code }));
    process.exitCode = controller.signal.aborted ? 130 : 1;
    if (configurationErrors.has(code)) console.error(usage);
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    client?.stop();
    try { inbox?.close(); }
    catch {
      console.error(JSON.stringify({ status: 'failed', code: 'INBOX_CLOSE_FAILED' }));
      process.exitCode = 1;
    }
  }
}
