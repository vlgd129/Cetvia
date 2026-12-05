import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDshClient } from './dsh.mjs';
import { presetDocument, presetId, presetName } from './profile.mjs';

function begin(turn) { return ['turn/start', { turn }]; }
function user(requestId, text, source = 'user') {
  return ['user/message', { source: { kind: source, rpcId: requestId }, content: [{ type: 'text', text }] }];
}
function assistant(turn, text) { return ['assistant/message', { turn, message: { content: [{ type: 'text', text }] } }]; }
function end(turn, kind = 'completed') { return ['turn/end', { turn, reason: { kind } }]; }

async function fixture(t, simulate = {}) {
  const parent = os.tmpdir();
  const cwd = await mkdtemp(path.join(parent, 'cetvia-dsh-fixture-'));
  const awaiting = [];
  const calls = [];
  const records = [];
  let exchanges = 0;
  let origin, cookie;
  const add = (...events) => records.push(...events.map(([type, data], index) => ({
    type: 'event', event: { type, data, seq: records.length + index, time: 1795700000000 + records.length + index }
  })));
  add(begin(1), user('other-old', '无关的旧留言'), assistant(1, '旧答复'), end(1));
  const socketErrors = [];
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      if (req.method === 'GET') {
        exchanges++;
        assert.equal(url.pathname, '/');
        assert.equal(url.searchParams.get('token'), 'fixture-launch-token-0001');
        res.writeHead(302, { 'set-cookie': cookie + '; Path=/; HttpOnly', location: simulate.redirect ?? '/' }).end();
        return;
      }
      assert.equal(req.headers.cookie, cookie);
      assert.equal(req.headers.origin, origin);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const envelope = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(envelope.type, 'client-request');
      assert.match(envelope.rpcId, /^[a-f0-9-]{36}$/);
      assert.equal(url.pathname, '/api/' + envelope.method);
      const { method } = envelope;
      const { args } = envelope.payload;
      const request = args.request;
      calls.push({ method, args });
      const respond = result => res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ type: 'server-response', rpcId: envelope.rpcId, result }));
      let value;
      switch (method) {
        case 'agentPresets/read':
          assert.deepEqual(args, { agentPreset: presetId });
          value = { agentPreset: presetId, name: presetName, content: simulate.preset ?? presetDocument + '\r\n' };
          break;
        case 'agentPresets/list':
          assert.deepEqual(args, {});
          value = { presets: [{ id: presetId, name: presetName, isDefault: true, broken: simulate.broken }] };
          break;
        case 'account/getState':
          assert.deepEqual(args, {});
          value = { status: 'credential-stored', links: { usageUrl: 'https://example.invalid/' }, attempt: null };
          break;
        case 'session/create':
          assert.equal(request.agentPreset, presetId);
          assert.equal(path.relative(cwd, request.cwd), '');
          value = { sessionId: 'fixture-session', agentPreset: presetId };
          break;
        case 'session/projections':
          assert.deepEqual(request, { sessionId: 'fixture-session' });
          if (awaiting.length && !simulate.timeout) {
            const next = awaiting.shift();
            add(...next);
          }
          value = { kind: 'sequenced', asOfSeq: records.length - 1,
            values: { agentPreset: presetId, workingDirectory: simulate.otherCwd ?? cwd,
              modelSelection: { next: simulate.selectedProvider ? { provider: simulate.selectedProvider } : null } } };
          break;
        case 'session/prompt': {
          assert.equal(request.sessionId, 'fixture-session');
          assert.equal(request.mode, 'queue');
          assert.match(request.requestId, /^[a-f0-9-]{36}$/);
          assert.deepEqual(request.content, [{ type: 'text', text: '用户原话' }, ...(simulate.image ? [{ type: 'image',
            mediaType: 'image/gif', data: simulate.image.toString('base64'), name: 'sticker.gif' }] : [])]);
          if (simulate.drop) { req.socket.destroy(); return; }
          if (simulate.reject) { respond({ ok: false, error: { code: 'session/rejected' } }); return; }
          awaiting.push(
            [begin(2), user('different-prompt', '不要把这轮认成我们的'), assistant(2, '另一个回复'), end(2)],
            [begin(3), user(request.requestId, request.content[0].text), ...(simulate.coalesced ? [user('different-again', '另一个用户')] : []),
             ['assistant/message', { turn: 3, message: { content: [{ type: 'text', text: '工具前的中间输出' }, { type: 'tool-call' }] } }],
             ['tool/call', { turn: 3, step: 1, callId: 'call-1', name: 'dy_search', arguments: '{"private":"hidden"}' }],
             ['tool/result', { turn: 3, step: 1, message: { role: 'tool', source: { kind: 'tool', callId: 'call-1' }, content: [] },
               meta: { cetviaReceipt: { count: 3 } } }],
             ['assistant/message', { turn: 3, message: { content: [{ type: 'reasoning', text: '不展示模型思考' }, { type: 'text', text: '小鲸的对应回复' }] } }], ...(simulate.incomplete ? [] : [end(3, simulate.turnFailure ? 'error' : 'completed')])]
          );
          value = { accepted: true };
          break;
        }
        case 'session/page': {
          assert.deepEqual(request.address, { kind: 'session', sessionId: 'fixture-session' });
          assert.equal(request.maxMessages, 60);
          const finish = Math.min(request.throughSeq + 1, request.beforeSeq ?? records.length);
          const from = request.beforeSeq === undefined && simulate.paginate ? Math.max(0, finish - 2) : 0;
          value = { records: records.slice(from, finish), hasMore: from > 0 };
          break;
        }
        default: throw new Error('unexpected method: ' + method);
      }
      respond({ ok: true, value });
    } catch (error) {
      socketErrors.push(error);
      res.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  const cookieName = 'dsh-auth-' + createHash('sha256').update(new URL(origin).host).digest('base64url');
  cookie = cookieName + '=fixture-auth-cookie-0123';
  const config = { origin, presetId, launchToken: 'fixture-launch-token-0001', pollIntervalMs: 10, replyTimeoutMs: 350 };
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.match(path.relative(parent, cwd), /^cetvia-dsh-fixture-[a-zA-Z0-9]+$/);
    await rm(cwd, { recursive: true, force: true });
    assert.deepEqual(socketErrors, []);
  });
  return { cwd, config, cookie, calls, get exchanges() { return exchanges; }, client: createDshClient(config) };
}

test('native image prompt preserves GIF bytes and returns only the actual admission receipt', async t => {
  const image = Buffer.from('GIF89a-original-animation');
  const run = await fixture(t, { image });
  let accepted;
  const result = await run.client.reply({ cwd: run.cwd, text: '用户原话',
    requestId: '12345678-1234-1234-1234-123456789012', image: { bytes: image, mime: 'image/gif', name: 'sticker.gif' },
    onAccepted: value => { accepted = value; } });
  assert.equal(accepted.requestId, '12345678-1234-1234-1234-123456789012');
  assert.equal(result.requestId, accepted.requestId);
  assert.equal(run.calls.filter(row => row.method === 'session/prompt').length, 1);
});

test('pins the preset and session, uses one actual HTTP submission, and returns only its matching DSH turn', async t => {
  const run = await fixture(t, { paginate: true });
  assert.deepEqual(await run.client.health(), { ok: true });
  assert.deepEqual(await run.client.accountStatus(), { status: 'credential-stored' });
  const { sessionId } = await run.client.openSession({ cwd: run.cwd });
  let requested, accepted;
  const pending = run.client.reply({ cwd: run.cwd, sessionId, text: '用户原话',
    onRequest(value) {
      assert.equal(run.calls.filter(row => row.method === 'session/prompt').length, 0);
      requested = value;
    },
    onAccepted(value) { accepted = value; }
  });
  await assert.rejects(run.client.reply({ cwd: run.cwd, sessionId, text: '另一条' }), { code: 'DSH_BUSY' });
  const reply = await pending;
  assert.deepEqual(requested, accepted);
  assert.deepEqual(reply, { ...accepted, text: '小鲸的对应回复' });
  assert.equal(reply.sessionId, 'fixture-session');
  assert.equal(run.exchanges, 1);
  assert.equal(run.calls.filter(row => row.method === 'session/create').length, 1);
  assert.equal(run.calls.filter(row => row.method === 'session/prompt').length, 1);
  assert.ok(run.calls.some(row => row.method === 'session/page' && row.args.request.beforeSeq !== undefined));
  const history = await run.client.history({ cwd: run.cwd, sessionId });
  assert.equal(history.at(-1).text, '小鲸的对应回复');
  assert.equal(history.at(-1).role, 'assistant');
  assert.match(history.at(-1).id, /^\d+$/);
  assert.equal(history.at(-1).requestId, reply.requestId);
  assert.deepEqual(history.at(-1).toolReceipts, [{ name: 'dy_search', status: 'done', count: 3 }]);
  assert.deepEqual(await run.client.reconcile({ cwd: run.cwd, sessionId, requestId: reply.requestId }),
    { status: 'completed', text: reply.text });
  assert.deepEqual(await run.client.reconcile({ cwd: run.cwd, sessionId, requestId: 'not-present' }), { status: 'absent' });
});

test('accepts an explicitly provided cookie file without making a launch exchange', async t => {
  const run = await fixture(t);
  const cookieFile = path.join(run.cwd, 'operator.cookie');
  await writeFile(cookieFile, run.cookie);
  const client = createDshClient({ ...run.config, launchToken: undefined, cookieFile });
  assert.deepEqual(await client.health(), { ok: true });
  assert.equal(run.exchanges, 0);
  assert.throws(() => createDshClient({ ...run.config, cookieFile }), { code: 'DSH_AUTH_CONFIG_INVALID' });
  for (const origin of ['http://localhost:3090', 'http://127.0.0.1:3090/api', 'http://127.0.0.1:3090@outside.invalid', 'https://127.0.0.1:3090']) {
    assert.throws(() => createDshClient({ ...run.config, origin }), { code: 'DSH_ORIGIN_INVALID' });
  }
});

test('preset changes, wrong session cwd, and foreign launch redirects fail before prompt', async t => {
  const changed = await fixture(t, { preset: presetDocument + '\n- id: extra\n  name: unexpected' });
  await assert.rejects(changed.client.openSession({ cwd: changed.cwd }), { code: 'DSH_PRESET_UNTRUSTED' });
  assert.equal(changed.calls.some(row => row.method === 'session/create'), false);
  const scope = await fixture(t, { otherCwd: path.dirname(changed.cwd) });
  await assert.rejects(scope.client.reply({ cwd: scope.cwd, sessionId: 'fixture-session', text: '用户原话' }), {
    code: 'DSH_SESSION_UNVERIFIED'
  });
  assert.equal(scope.calls.some(row => row.method === 'session/prompt'), false);
  const provider = await fixture(t, { selectedProvider: 'another-provider' });
  await assert.rejects(provider.client.openSession({ cwd: provider.cwd, sessionId: 'fixture-session' }),
    { code: 'DSH_PROVIDER_UNVERIFIED' });
  assert.equal(provider.calls.some(row => row.method === 'session/prompt'), false);
  const redirect = await fixture(t, { redirect: 'http://127.0.0.1:65534/' });
  await assert.rejects(redirect.client.health(), { code: 'DSH_AUTH_UNAVAILABLE' });
  assert.equal(redirect.calls.length, 0);
});

test('does not replay lost submissions, rejected submissions, expired replies, or ambiguous turns', async t => {
  for (const [options, code, pending] of [
    [{ drop: true }, 'DSH_SUBMISSION_UNCERTAIN', true],
    [{ reject: true }, 'DSH_REQUEST_REJECTED', undefined],
    [{ timeout: true }, 'DSH_REPLY_PENDING', true],
    [{ coalesced: true }, 'DSH_REPLY_UNVERIFIED', true],
    [{ turnFailure: true }, 'DSH_TURN_FAILED', undefined]
  ]) {
    const run = await fixture(t, options);
    await assert.rejects(run.client.reply({ cwd: run.cwd, sessionId: 'fixture-session', text: '用户原话' }), error => {
      assert.equal(error.code, code);
      assert.equal(error.pending, pending);
      assert.equal(error.sessionId, 'fixture-session');
      assert.match(error.requestId, /^[a-f0-9-]{36}$/);
      return true;
    });
    assert.equal(run.calls.filter(row => row.method === 'session/prompt').length, 1);
  }
});


test('reconciling incomplete and failed turns omits their assistant records and never resubmits', async t => {
  for (const [options, status] of [[{ incomplete: true }, 'pending'], [{ turnFailure: true }, 'failed']]) {
    const run = await fixture(t, options);
    const sessionId = 'fixture-session';
    let requestId;
    const stop = new AbortController();
    const args = { cwd: run.cwd, sessionId, text: '用户原话', signal: stop.signal,
      onAccepted(value) { requestId = value.requestId; if (status === 'pending') stop.abort(); } };
    await assert.rejects(run.client.reply(args), { code: status === 'pending' ? 'DSH_REPLY_CANCELLED' : 'DSH_TURN_FAILED' });
    if (status === 'pending') await run.client.history({ cwd: run.cwd, sessionId });
    assert.deepEqual(await run.client.reconcile({ cwd: run.cwd, sessionId, requestId }), { status });
    const history = await run.client.history({ cwd: run.cwd, sessionId });
    assert.deepEqual(history.filter(row => row.requestId === requestId).map(row => row.role), ['user']);
    assert.equal(run.calls.filter(row => row.method === 'session/prompt').length, 1);
  }
});
