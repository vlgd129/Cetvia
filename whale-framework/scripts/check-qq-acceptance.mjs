import { OneBotClient } from '../src/channels/onebot-client.mjs';

const evidence = { liveSendVerified: false, productionSwitched: false };
const deadlineMs = 5000;

function configuration(env) {
  const upstream = new URL(env.WHALE_ONEBOT_WS_URL);
  const candidate = new URL(env.WHALE_QQ_ACCEPT_HTTP_URL);
  const upstreamToken = env.WHALE_ONEBOT_WS_TOKEN;
  const expectedApplication = env.WHALE_ONEBOT_EXPECT_APP;
  const candidateToken = env.WHALE_QQ_HTTP_TOKEN;
  const account = env.WHALE_ONEBOT_SELF_ID;
  if (!['ws:', 'wss:'].includes(upstream.protocol) || !['127.0.0.1', '[::1]'].includes(upstream.hostname) ||
      upstream.username || upstream.password || upstream.search || upstream.hash ||
      candidate.protocol !== 'http:' || candidate.hostname !== '127.0.0.1' || !candidate.port ||
      candidate.username || candidate.password || candidate.pathname !== '/' || candidate.search || candidate.hash ||
      !upstreamToken?.trim() || !/^[a-zA-Z0-9._~-]{16,256}$/.test(candidateToken ?? '') ||
      (expectedApplication !== undefined && !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(expectedApplication)) ||
      upstreamToken === candidateToken || !/^[1-9]\d{0,31}$/.test(account ?? '') ||
      (upstream.protocol === 'ws:' && upstream.hostname === candidate.hostname &&
        (upstream.port || '80') === candidate.port)) throw new TypeError('Invalid QQ acceptance configuration');
  return { upstream, candidate, upstreamToken, candidateToken, account, expectedApplication };
}

function matchingAccount(body, expected) {
  const id = body?.user_id;
  return (typeof id === 'string' || Number.isSafeInteger(id)) && String(id) === expected;
}

function healthy(body) {
  return body?.online === true && body.good === true;
}

async function upstreamChecks({ upstream, upstreamToken, account, expectedApplication }) {
  const client = new OneBotClient({ connection: () => ({ url: upstream.href, accessToken: upstreamToken }),
    expectedSelfId: account, expectedApplication, readOnly: true, reconnect: false,
    connectTimeoutMs: deadlineMs, requestTimeoutMs: deadlineMs });
  const checks = { upstreamAccount: false, upstreamOnline: false, upstreamProtocol: false };
  try {
    await client.start();
    const options = { connectionGeneration: client.connectionGeneration };
    checks.upstreamAccount = matchingAccount(await client.call('get_login_info', {}, options), account);
    if (!checks.upstreamAccount) return checks;
    const [version, status] = await Promise.allSettled([
      client.call('get_version_info', {}, options), client.call('get_status', {}, options)
    ]);
    const current = client.connectionGeneration === options.connectionGeneration;
    checks.upstreamProtocol = current && version.status === 'fulfilled' &&
      ['11', 'v11'].includes(String(version.value?.protocol_version).toLowerCase());
    checks.upstreamOnline = current && status.status === 'fulfilled' && healthy(status.value);
  } catch {}
  finally { client.stop(); }
  return checks;
}

async function candidateRead(candidate, token, route) {
  try {
    const response = await fetch(new URL(route, candidate), { headers: { authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(deadlineMs), redirect: 'error' });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 32 * 1024) return null;
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const body = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
    if (body?.status === 'ok' && body.retcode === 0) return body.data ?? null;
  } catch {}
  return null;
}

async function candidateChecks({ candidate, candidateToken, account, expectedApplication }) {
  const routes = ['/healthz', '/get_login_info', '/get_status'];
  if (expectedApplication !== undefined) routes.push('/get_version_info');
  const [state, identity, status, version] = await Promise.all(routes
    .map(route => candidateRead(candidate, candidateToken, route)));
  return {
    candidateAccount: matchingAccount(identity, account),
    candidateOnline: healthy(status),
    candidateVerified: state?.upstreamConnected === true && state.upstreamVerified === true,
    candidateReadOnly: state?.upstreamConnected === true && [undefined, false].includes(state.sendingConfigured) &&
      [undefined, false].includes(state.voiceTranscriptionConfigured),
    ...(expectedApplication === undefined ? {} : {
      candidateApplication: typeof version?.app_name === 'string' &&
        version.app_name.toLowerCase() === expectedApplication.toLowerCase() &&
        ['11', 'v11'].includes(String(version.protocol_version).toLowerCase())
    })
  };
}

let settings;
try { settings = configuration(process.env); } catch {
  console.log(JSON.stringify({ status: 'failed', code: 'INVALID_ACCEPTANCE_CONFIG', ...evidence }));
  process.exitCode = 1;
}
if (settings) {
  try {
    const [upstream, candidate] = await Promise.all([upstreamChecks(settings), candidateChecks(settings)]);
    const checks = { ...upstream, ...candidate };
    const ready = Object.values(checks).every(Boolean);
    console.log(JSON.stringify({ status: ready ? 'ready' : 'blocked', checks, ...evidence }));
    if (!ready) process.exitCode = 2;
  } catch {
    console.log(JSON.stringify({ status: 'failed', code: 'ACCEPTANCE_CHECK_FAILED', ...evidence }));
    process.exitCode = 1;
  }
}
