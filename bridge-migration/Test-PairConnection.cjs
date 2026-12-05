'use strict';

const assert = require('node:assert/strict');
const { randomUUID, generateKeyPairSync, sign } = require('node:crypto');
const { lstat, mkdtemp, readFile, rename, rm, unlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { startConnection } = require('./pairing/connection.cjs');

function makeRequest(privateKey, overrides = {}) {
  const envelope = { version: 1, id: randomUUID(), createdAt: Date.now(), method: 'pairing/status', payload: {}, ...overrides };
  const { version, id, createdAt, method, payload } = envelope;
  envelope.signature = sign(null, Buffer.from(JSON.stringify([version, id, createdAt, method, payload])), privateKey).toString('base64');
  return envelope;
}

async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function until(condition, label) {
  const deadline = Date.now() + 6000;
  while (!await condition()) {
    if (Date.now() > deadline) assert.fail(label);
    await delay(15);
  }
}

test('signed requests can only query the non-owner baseline until revocation', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cetvia-pair-probe-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  let peer, probeCount = 0, disposeCount = 0;
  let baseline = { type: 'baseline', owner: false, grants: [] };
  let waitForRevoke = false;
  const ctx = {
    connection: {
      createPeer({ principal, interactions }) {
        assert.equal(principal.kind, 'cetvia-pairing');
        assert.match(principal.fingerprint, /^[a-f0-9]{64}$/);
        assert.equal(interactions, 'none');
        const controller = new AbortController();
        peer = { signal: controller.signal, dispose() { disposeCount++; controller.abort(); } };
        return peer;
      }
    },
    typertGateway: {
      async *stream(request) {
        assert.equal(request.peer, peer);
        assert.equal(request.namespace, 'remoteAccess');
        assert.equal(request.method, 'follow');
        assert.deepEqual(request.args, {});
        probeCount++;
        if (waitForRevoke) {
          const { signal } = request;
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          signal.throwIfAborted();
        }
        yield baseline;
      }
    }
  };
  const options = { root, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
  let stop = await startConnection(ctx, options);
  t.after(async () => {
    await stop();
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith('cetvia-pair-probe-'));
    await rm(root, { recursive: true, force: true });
  });
  const requests = path.join(root, 'pairing', 'requests');
  const responses = path.join(root, 'pairing', 'responses');
  async function publish(envelope, fileId = envelope.id) {
    const temp = path.join(requests, '.' + randomUUID() + '.tmp');
    const file = path.join(requests, fileId + '.json');
    await writeFile(temp, JSON.stringify(envelope), { flag: 'wx' });
    await rename(temp, file);
    return { input: file, output: path.join(responses, fileId + '.json') };
  }
  async function assertStatus(expected) {
    const envelope = makeRequest(privateKey);
    const { output } = await publish(envelope);
    await until(() => exists(output), 'status response');
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), { id: envelope.id, ...expected });
    await unlink(output);
    return envelope;
  }
  const signed = await assertStatus({ ok: true, value: { ready: true, sessionIds: [] } });
  assert.equal(probeCount, 1);
  await stop();
  stop = await startConnection(ctx, options);
  const tampered = makeRequest(privateKey);
  tampered.createdAt--;
  const invalid = [
    signed, makeRequest(other.privateKey), tampered,
    makeRequest(privateKey, { createdAt: Date.now() - 60_000 }),
    makeRequest(privateKey, { createdAt: Date.now() + 60_000 }),
    makeRequest(privateKey, { method: 'pairing/other' }),
    makeRequest(privateKey, { payload: { unexpected: true } })
  ];
  const files = await Promise.all(invalid.map(envelope => publish(envelope)));
  files.push(await publish(makeRequest(privateKey), randomUUID()));
  await until(async () => (await Promise.all(files.map(file => exists(file.input)))).every(value => !value), 'reject invalid envelopes');
  assert.deepEqual(await Promise.all(files.map(file => exists(file.output))), files.map(() => false));
  assert.equal(probeCount, 1);
  baseline = { type: 'baseline', owner: true };
  await assertStatus({ ok: false });
  assert.equal(probeCount, 2);
  waitForRevoke = true;
  const inflight = await publish(makeRequest(privateKey));
  await until(() => probeCount === 3, 'start pending probe');
  await Promise.all([stop(), stop()]);
  assert.equal(disposeCount, 2);
  assert.equal(await exists(inflight.output), false);
});

test('explicit session grant admits only its own signed chat and matches the current prompt', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cetvia-pair-chat-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const sessionId = 'session-test-007';
  let peer, policy, onChatOpened, promptCount = 0, gate, held = false, sharedTurn = false;
  const ctx = {
    connection: {
      createPeer({ principal, interactions }) {
        assert.equal(interactions, 'none');
        const controller = new AbortController();
        peer = { principal, signal: controller.signal, dispose() { controller.abort(); } };
        return peer;
      }
    },
    remoteAccess: {
      registerPolicy(kind, granted) {
        assert.equal(kind, 'cetvia-pairing');
        policy = granted;
        return () => { policy = undefined; };
      }
    },
    typertGateway: {
      async invoke(options) {
        const { request } = options.args;
        assert.equal(options.peer, peer);
        assert.equal(options.method, 'prompt');
        assert.equal(options.namespace, 'session');
        assert.equal(request.sessionId, sessionId);
        assert.equal(request.mode, 'queue');
        assert.deepEqual(request.content, [{ type: 'text', text: 'ping' }]);
        promptCount++;
        onChatOpened(request.requestId);
        return { accepted: true };
      },
      async *stream(options) {
        assert.equal(options.peer, peer);
        if (options.namespace === 'remoteAccess') {
          yield { type: 'baseline', owner: false };
          return;
        }
        assert.equal(options.namespace, 'session');
        assert.equal(options.method, 'follow');
        assert.deepEqual(options.args.request.address, { kind: 'session', sessionId });
        gate = new Promise(resolve => { onChatOpened = resolve; });
        yield { type: 'snapshot', records: [{ type: 'event', event: { type: 'assistant/message', data: { turn: 7 } } }] };
        const rpcId = await gate;
        if (held) {
          const { signal } = options;
          if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          signal.throwIfAborted();
        }
        function event(type, data) { return { type: 'event', event: { type, data } }; }
        function reply(turn, text) { return event('assistant/message', { turn, message: { content: [{ type: 'text', text }] } }); }
        yield event('turn/start', { turn: 8 });
        yield event('user/message', { source: { kind: 'user', rpcId, principal: { kind: 'owner' } } });
        yield reply(8, 'unrelated');
        yield event('turn/end', { turn: 8, reason: { kind: 'completed' } });
        yield event('turn/start', { turn: 9 });
        yield event('user/message', { source: { kind: 'user', rpcId, principal: peer.principal } });
        if (sharedTurn) yield event('user/message', { source: { kind: 'user', rpcId: randomUUID() } });
        yield reply(8, 'unrelated');
        yield event('tool/call',{turn:9,step:1,callId:'c',name:'dy_search',arguments:{query:'private-fixture'}});
        yield event('tool/result',{turn:9,step:1,message:{role:'tool',source:{kind:'tool',callId:'c'},content:[]},meta:{cetviaReceipt:{count:3}}});
        yield reply(9, 'pong');
        yield event('turn/end', { turn: 9, reason: { kind: 'completed' } });
      }
    }
  };
  async function submit(id, method = 'pairing/chat') {
    const envelope = makeRequest(privateKey, { method, payload: method === 'pairing/chat' ? { sessionId: id, text: 'ping' } : {} });
    const input = path.join(root, 'pairing', 'requests', envelope.id + '.json');
    const file = path.join(root, 'pairing', 'responses', envelope.id + '.json');
    const temp = path.join(root, 'pairing', '.' + randomUUID() + '.tmp');
    await writeFile(temp, JSON.stringify(envelope), { flag: 'wx' });
    await rename(temp, input);
    return file;
  }
  async function result(id, method) {
    const file = await submit(id, method);
    await until(() => exists(file), 'chat result file');
    const { id: ignored, ...message } = JSON.parse(await readFile(file, 'utf8'));
    return message;
  }
  const options = { root, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
  let stop = await startConnection(ctx, options);
  t.after(async () => {
    await stop();
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith('cetvia-pair-chat-'));
    await rm(root, { recursive: true, force: true });
  });
  assert.deepEqual(await result(sessionId), { ok: false, code: 'SESSION_NOT_AUTHORIZED' });
  await stop();
  const otherSession = 'session-test-008';
  stop = await startConnection(ctx, { ...options, sessionIds: [sessionId, otherSession] });
  assert.deepEqual(policy.bindings(peer.principal), [{
    resource: { kind: 'session', id: sessionId }, role: { actions: ['session/follow', 'session/prompt'] }
  }, { resource: { kind: 'session', id: otherSession }, role: { actions: ['session/follow', 'session/prompt'] } }]);
  assert.deepEqual(policy.bindings({ ...peer.principal, fingerprint: 'different' }), []);
  assert.deepEqual(await result('session-other'), { ok: false, code: 'SESSION_NOT_AUTHORIZED' });
  assert.equal(promptCount, 0);
  assert.deepEqual(await result(sessionId), { ok: true, value: { sessionId, text: 'pong' } });
  sharedTurn = true;
  assert.deepEqual(await result(sessionId), { ok: false, code: 'CHAT_INCOMPLETE' });
  sharedTurn = false;
  const { pairedCall } = await import('./paired-transport.mjs');
  const { PairedSessionClient } = await import('./paired-session.mjs');
  const directory = path.join(root, 'pairing');
  await writeFile(path.join(directory, 'identity.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx' });
  const call = (method, payload, options) => pairedCall(method, payload, { ...options, directory });
  const client = new PairedSessionClient(call);
  assert.equal(await client.checkChat([sessionId]), 1);
  const requestId = randomUUID();
  const request = { requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: 'ping' }] };
  assert.equal((await client.sessions.prompt(request)).result.value.requestId, requestId);
  const events = client.events.mux({});
  const received = [];
  for (let i = 0; i < 4; i++) received.push((await events.next()).value.payload.event);
  await events.return();
  assert.deepEqual(received.map(event => event.type), ['turn/start','user/message','assistant/message','turn/end']);
  assert.deepEqual(received[1].data,{turn:9,source:{kind:'user',rpcId:requestId}});
  assert.deepEqual(received[2].data, {turn:9,message:{content:[{type:'text',text:'pong'}]},
    cetviaPairedReceipts:[{name:'dy_search',status:'done',count:3}],cetviaPanelDeliveries:[]});
  assert.ok(!JSON.stringify(received).includes('private-fixture'));
  assert.equal((await client.sessions.prompt(request)).result.value.accepted, true);
  await assert.rejects(client.sessions.prompt({ ...request, content: [{ type: 'text', text: 'different' }] }), /REQUEST_ID_CONFLICT/);
  assert.equal(promptCount, 3);
  sharedTurn = true;
  const mixedRequest = { ...request, requestId: randomUUID() };
  assert.equal((await client.sessions.prompt(mixedRequest)).result.value.accepted, true);
  await assert.rejects(client.events.mux({}).next(), new RegExp(mixedRequest.requestId));
  sharedTurn = false;
  held = true;
  const pending = await submit(sessionId);
  await until(() => promptCount === 5, 'held chat accepted');
  assert.deepEqual(await result(sessionId), { ok: false, code: 'SESSION_BUSY' });
  assert.deepEqual(await result(null, 'pairing/status'), { ok: true, value: { ready: true, sessionIds: [sessionId, otherSession] } });
  await stop();
  assert.equal(policy, undefined);
  assert.equal(await exists(pending), false);
});
