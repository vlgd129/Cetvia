import { parseArgs } from 'node:util';
import { OneBotClient, OneBotClientError } from '../src/channels/onebot-client.mjs';

function configuration(env, args) {
  const { values } = parseArgs({ args, options: { 'heartbeat-seconds': { type: 'string', default: '0' } } });
  const seconds = values['heartbeat-seconds'];
  const { WHALE_ONEBOT_WS_URL: url, WHALE_ONEBOT_WS_TOKEN: accessToken, WHALE_ONEBOT_SELF_ID: accountId } = env;
  const endpoint = new URL(url);
  if (!['ws:', 'wss:'].includes(endpoint.protocol) || !['127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      typeof accessToken !== 'string' || !accessToken.trim() || !/^[1-9]\d{0,31}$/.test(accountId ?? '') ||
      !/^(0|[1-9]\d?)$/.test(seconds) || Number(seconds) > 60) throw new TypeError('Invalid QQ health probe configuration');
  return { endpoint, accessToken, accountId, waitMs: Number(seconds) * 1000 };
}

async function sample(client, waitMs) {
  let reportHeartbeat, timer;
  const nextHeartbeat = new Promise(resolve => { reportHeartbeat = resolve; });
  const offHeartbeat = client.on('event', event => {
    if (event.post_type !== 'meta_event' || event.meta_event_type !== 'heartbeat') return;
    reportHeartbeat({ received: true, online: event.status?.online === true, good: event.status?.good === true });
  });
  const offClose = client.on('close', () => reportHeartbeat({ received: false, connected: false }));
  try {
    await client.start();
    const options = { connectionGeneration: client.connectionGeneration };
    await client.call('get_login_info', {}, options);
    const [version, status] = await Promise.all([
      client.call('get_version_info', {}, options),
      client.call('get_status', {}, options),
    ]);
    const heartbeat = waitMs ? await Promise.race([nextHeartbeat, new Promise(resolve => {
      timer = setTimeout(() => resolve({ received: false, connected: client.isConnected }), waitMs);
    })]) : undefined;
    const result = { accountVerified: true, protocolV11: ['11', 'v11'].includes(String(version?.protocol_version).toLowerCase()),
      online: status?.online === true, receiveHealthy: status?.good === true, connected: client.isConnected,
      ...(heartbeat && { heartbeat }) };
    return { status: result.protocolV11 && result.online && result.receiveHealthy && result.connected &&
      (!heartbeat || (heartbeat.received && heartbeat.online && heartbeat.good)) ? 'healthy' : 'degraded', ...result };
  } finally {
    clearTimeout(timer);
    offHeartbeat(); offClose();
    client.stop();
  }
}

try {
  const { endpoint, accessToken, accountId, waitMs } = configuration(process.env, process.argv.slice(2));
  const client = new OneBotClient({ connection: () => ({ url: endpoint.href, accessToken }), expectedSelfId: accountId,
    readOnly: true, reconnect: false, connectTimeoutMs: 5000, requestTimeoutMs: 5000 });
  const report = await sample(client, waitMs);
  console.log(JSON.stringify(report));
  if (report.status !== 'healthy') process.exitCode = 2;
} catch (error) {
  console.error(JSON.stringify({ status: 'failed', code: error instanceof OneBotClientError ? error.code : 'INVALID_HEALTH_PROBE_CONFIGURATION' }));
  process.exitCode = 1;
}
