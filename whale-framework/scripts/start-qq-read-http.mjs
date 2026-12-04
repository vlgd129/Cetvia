import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { OneBotClient, OneBotClientError } from '../src/channels/onebot-client.mjs';
import { startQqReadHttp } from '../src/gateway/read-http.mjs';
import { createQqGatewaySender, GatewaySendError } from '../src/gateway/send-controller.mjs';
import { createVerifiedQqEvents } from '../src/gateway/upstream-events.mjs';

function configuration() {
  const { values } = parseArgs({ options: { send: { type: 'boolean' }, 'transcribe-voice': { type: 'boolean' },
    'env-file': { type: 'string' }, 'qq-interactions': { type: 'boolean' }, 'qq-nickname': { type: 'boolean' },
    'qq-revoke': { type: 'boolean' }, 'qq-requests': { type: 'boolean' }, 'qq-group-admin': { type: 'boolean' },
    'qq-group-notices': { type: 'boolean' }, 'qq-favorite-emoji': { type: 'boolean' } } });
  if (values['env-file'] !== undefined) {
    if (!path.isAbsolute(values['env-file'])) throw new TypeError('Use an absolute local configuration path');
    process.loadEnvFile(values['env-file']);
  }
  const upstream = new URL(process.env.WHALE_ONEBOT_WS_URL);
  const upstreamToken = process.env.WHALE_ONEBOT_WS_TOKEN;
  const accountId = process.env.WHALE_ONEBOT_SELF_ID;
  const accessToken = process.env.WHALE_QQ_HTTP_TOKEN;
  const port = process.env.WHALE_QQ_HTTP_PORT ?? '3222';
  const provider = process.env.WHALE_ONEBOT_PROVIDER ?? 'snowluma';
  const expectedApplication = process.env.WHALE_ONEBOT_EXPECT_APP;
  if (!['ws:', 'wss:'].includes(upstream.protocol) || !['127.0.0.1', '[::1]'].includes(upstream.hostname) ||
      upstream.username || upstream.password || upstream.search || upstream.hash || !upstreamToken ||
      !/^[1-9]\d{0,31}$/.test(accountId ?? '') || !/^\d{1,5}$/.test(port) || Number(port) > 65535 ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(provider) ||
      !/^[a-zA-Z0-9._~-]{16,256}$/.test(accessToken ?? '') || accessToken === upstreamToken) {
    throw new TypeError('Invalid local QQ gateway configuration');
  }
  const mutationFlags = ['qq-revoke', 'qq-requests', 'qq-group-admin', 'qq-group-notices', 'qq-favorite-emoji'];
  const writeFlags = ['qq-interactions', 'qq-nickname', ...mutationFlags];
  if (!values.send && writeFlags.some(name => values[name])) throw new TypeError('QQ writes require the shared sender');
  const mutationEnabled = mutationFlags.some(name => values[name]);
  if (mutationEnabled && (!['snowluma', 'neronet'].includes(provider) || expectedApplication?.toLowerCase() !== provider)) {
    throw new TypeError('QQ mutations require a pinned supported upstream application');
  }
  const scopes = name => process.env[name]?.split(',').map(scope => scope.trim()) ?? [];
  const sending = values.send ? {
    database: process.env.WHALE_QQ_SEND_DB,
    allowedScopes: scopes('WHALE_QQ_SEND_SCOPES'),
    allowInteractions: values['qq-interactions'] ?? false,
    allowNicknameChange: values['qq-nickname'] ?? false,
    allowRevoke: values['qq-revoke'] ?? false,
    allowRequests: values['qq-requests'] ?? false,
    allowGroupAdmin: values['qq-group-admin'] ?? false,
    allowGroupNotices: values['qq-group-notices'] ?? false,
    allowFavoriteEmoji: values['qq-favorite-emoji'] ?? false,
    allowedRevokeScopes: scopes('WHALE_QQ_REVOKE_SCOPES'),
    allowedRequestScopes: scopes('WHALE_QQ_REQUEST_SCOPES'),
    allowedGroupAdminScopes: scopes('WHALE_QQ_GROUP_ADMIN_SCOPES'),
    allowedGroupNoticeScopes: scopes('WHALE_QQ_GROUP_NOTICE_SCOPES'),
    allowedFavoriteEmojiScopes: scopes('WHALE_QQ_FAVORITE_EMOJI_SCOPES')
  } : null;
  const voiceScopes = values['transcribe-voice'] ? (process.env.WHALE_QQ_VOICE_SCOPES ?? '').split(',').map(scope => scope.trim()) : null;
  if (voiceScopes && provider !== 'snowluma') throw new TypeError('Voice transcription requires the SnowLuma provider');
  const reverseUrl = process.env.WHALE_QQ_REVERSE_WS_URL;
  const reverseToken = process.env.WHALE_QQ_REVERSE_WS_TOKEN;
  const reportUrl = process.env.WHALE_QQ_REPORT_HTTP_URL;
  const reportSecret = process.env.WHALE_QQ_REPORT_HTTP_SECRET;
  const inboxFile = process.env.WHALE_QQ_INBOX_DB;
  const inboxScopes = (process.env.WHALE_QQ_INBOX_SCOPES ?? '').split(',').map(scope => scope.trim());
  if ((reverseUrl && (!reverseToken || reverseToken === accessToken || reverseToken === upstreamToken)) ||
      (reportUrl && (!reportSecret || reportSecret === accessToken || reportSecret === upstreamToken))) {
    throw new TypeError('Independent integration credentials are required');
  }
  return { upstream: upstream.href, upstreamToken, accountId, expectedApplication, provider, accessToken, port: Number(port), sending,
    voiceScopes, reverseUrl, reverseToken, reportUrl, reportSecret, inboxFile, inboxScopes };
}

let client, sendClient, sendVerification, events, sender, voiceTranscription, api, reverse, reporter, journal, stopping;

function stop() {
  stopping ??= (async () => {
    try {
      voiceTranscription?.close();
      await reverse?.close().catch(() => {});
      await Promise.allSettled([reporter?.close(), api?.close()]);
    } finally {
      try { await sender?.close(); }
      finally {
        try { journal?.close(); }
        finally { sendVerification?.close(); sendClient?.stop(); events?.close(); client?.stop(); }
      }
    }
  })();
  return stopping;
}

function verificationStatus(transport, verification) {
  const state = verification.state();
  const { reconnects, lastError, stopped } = transport.health();
  return {
    ...state,
    ...(stopped && lastError === 'APPLICATION_MISMATCH' ? { status: 'application-mismatch' } : {}),
    reconnects, lastError, stopped
  };
}

async function checkStartupConnection(transport, verification, signal) {
  try {
    await transport.start();
    await verification.waitForVerification({ signal });
  } catch (error) {
    // The client has already scheduled any recoverable connection retry.
    if (!(error instanceof OneBotClientError)) throw error;
  }
}

try {
  const { upstream, upstreamToken, accountId, expectedApplication, provider, accessToken, port, sending, voiceScopes, reverseUrl, reverseToken,
    reportUrl, reportSecret, inboxFile, inboxScopes } = configuration();
  const connection = () => ({ url: upstream, accessToken: upstreamToken });
  client = new OneBotClient({ connection, expectedSelfId: accountId, expectedApplication, readOnly: true,
    snowlumaReadExtensions: provider === 'snowluma', reconnect: true });
  events = createVerifiedQqEvents(client, accountId);
  if (inboxFile) {
    const { attachQqInboxJournal } = await import('../src/gateway/inbox-journal.mjs');
    journal = attachQqInboxJournal({ client, events, file: inboxFile, provider, accountId, scopes: inboxScopes });
  }
  if (sending) {
    sendClient = new OneBotClient({ connection, expectedSelfId: accountId, expectedApplication, readOnly: false, reconnect: true });
    sendVerification = createVerifiedQqEvents(sendClient, accountId);
    sender = createQqGatewaySender({ ...sending, client: sendClient, accountId, provider, events });
  }
  if (voiceScopes) {
    const { createVoiceTranscription } = await import('../src/gateway/voice-transcription.mjs');
    voiceTranscription = createVoiceTranscription({ connection, accountId, expectedApplication, allowedScopes: voiceScopes });
  }
  const verifiedSender = sender && {
    allowsAction: sender.allowsAction,
    send(request) {
      const readGeneration = events.getVerifiedGeneration();
      const writeGeneration = sendVerification.getVerifiedGeneration();
      if (readGeneration === null || writeGeneration === null) {
        throw new GatewaySendError('UPSTREAM_UNAVAILABLE', 503);
      }
      return sender.send({ ...request, isCurrent: () =>
        events.getVerifiedGeneration() === readGeneration && sendVerification.getVerifiedGeneration() === writeGeneration &&
        (request.isCurrent?.() ?? true) });
    }
  };
  api = await startQqReadHttp({ client, accountId, accessToken, provider, port, events, sender: verifiedSender, voiceTranscription,
    getIntegrationState: () => ({
      verification: verificationStatus(client, events),
      ...(sendVerification ? { sendVerification: verificationStatus(sendClient, sendVerification) } : {}),
      ...(reverse ? { reverseWebSocket: reverse.state() } : {}),
      ...(reporter ? { httpEventReport: reporter.health() } : {}),
      ...(journal ? { inbox: journal.state() } : {})
    }) });
  const wsUrl = api.url.replace(/^http:/, 'ws:');
  if (reverseUrl) {
    const { startQqReverseWebSocket } = await import('../src/gateway/reverse-websocket.mjs');
    reverse = startQqReverseWebSocket({ targetUrl: reverseUrl, targetAccessToken: reverseToken,
      gatewayUrl: wsUrl, gatewayAccessToken: accessToken, accountId, getVerifiedGeneration: events.getVerifiedGeneration,
      maxActionBytes: sender ? 4 * 1024 * 1024 : 16 * 1024 });
  }
  if (reportUrl) {
    const { createOneBotHttpEventReporter } = await import('../src/gateway/http-event-report.mjs');
    reporter = createOneBotHttpEventReporter({ events, accountId, url: reportUrl, secret: reportSecret });
  }
  const shutdown = () => stop().catch(() => { process.exitCode = 1; });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  // Preserve the ready announcement for an immediately verified upstream.
  const startupCheck = AbortSignal.timeout(1000);
  const connections = [checkStartupConnection(client, events, startupCheck)];
  if (sendClient) connections.push(checkStartupConnection(sendClient, sendVerification, startupCheck));
  await Promise.race([Promise.all(connections), delay(1000, undefined, { ref: false })]);
  const upstreamVerified = events.getVerifiedGeneration() !== null;
  const sendUpstreamVerified = sendVerification?.getVerifiedGeneration() != null;
  if (!stopping) console.log(JSON.stringify({
    status: upstreamVerified && (!sender || sendUpstreamVerified) ? 'ready' : 'listening', url: api.url, wsUrl,
    upstreamVerified, sendingConfigured: Boolean(sender), ...(sender ? { sendUpstreamVerified } : {}),
    reverseWebSocketConfigured: Boolean(reverse), httpEventReportConfigured: Boolean(reporter), inboxConfigured: Boolean(journal),
    ...(voiceTranscription ? { voiceTranscriptionConfigured: true } : {})
  }));
} catch (error) {
  await stop().catch(() => {});
  console.error(JSON.stringify({ status: 'failed', code: error instanceof OneBotClientError ? error.code :
    error?.code === 'EADDRINUSE' ? 'PORT_IN_USE' : 'QQ_HTTP_START_FAILED' }));
  process.exitCode = 1;
}
