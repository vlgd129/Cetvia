'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { createController, makeRoute } = require('./pairing/index.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cetvia-owner-'));
  const stateDir = path.join(root, 'host');
  await fs.mkdir(path.join(root, 'pairing'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const publicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  let id = randomUUID();
  let clock = Date.now();
  let starts = 0, stops = 0;
  const publish = () => fs.writeFile(path.join(root, 'pairing', 'request.json'), JSON.stringify({ version: 1, id, createdAt: clock, publicKey }));
  const create = (sessionIds = []) => createController({ root, stateDir, now: () => clock, start: async (args) => {
    assert.deepEqual(args, { root, publicKey, sessionIds });
    starts++;
    return async () => { stops++; };
  } });
  return { root, create, publish, nextId: () => { id = randomUUID(); }, expire: () => { clock += 300000; }, counts: () => [starts, stops] };
}
function action(view, name) {
  return { id: view.id, scope: view.scope, fingerprint: view.fingerprint, action: name, sessionIds: view.sessionIds || [],
    revision: view.revision, catalogVersion: view.catalogVersion };
}

const chatScope = 'pairing/status+chat/prompt+chat/poll-v2';

async function listSessions(dir, sessions) {
  await fs.mkdir(path.join(dir, 'state'), { recursive: true });
  await fs.writeFile(path.join(dir, 'state', 'sessions.json'), JSON.stringify({ sessions }));
}

const waitFor = async predicate => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Timed out waiting for DSH pairing recovery.');
};

test('A lost DSH listener is restored on the existing grant without interrupting healthy connections', async t => {
  const f = await fixture(t);
  const stateDir = path.join(f.root, 'health-host');
  const sessionId = 'authorized-session';
  await listSessions(f.root, { 'private:sample': sessionId });
  await f.publish();
  let starts = 0;
  let failStarts = 0;
  let connection;
  const controller = createController({
    root: f.root, stateDir, healthCheckMs: 15, retryBaseMs: 10, retryMaxMs: 20,
    start: async ({ sessionIds }) => {
      assert.deepEqual(sessionIds, [sessionId]);
      starts++;
      if (failStarts > 0) { failStarts--; throw Error('temporary DSH transport failure'); }
      const current = { alive: true };
      connection = current;
      const stop = async () => { current.alive = false; };
      stop.isAlive = () => current.alive;
      return stop;
    },
  });
  const pending = await controller.handle();
  const approved = await controller.handle({ ...action(pending, 'approve'), scope: chatScope, sessionIds: [sessionId] });
  assert.equal(approved.active, true);
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(starts, 1, 'a healthy listener should not be interrupted');

  failStarts = 1;
  connection.alive = false;
  assert.equal((await controller.handle()).active, false);
  await waitFor(() => starts >= 3);
  assert.equal((await controller.handle()).active, true);
  await controller.handle(action(approved, 'revoke'));
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(starts, 3, 'a revoked listener should stay disconnected');
  await controller.dispose();
});

test('Automatic listener recovery never starts before an owner grant exists', async t => {
  const f = await fixture(t);
  let starts = 0;
  const controller = createController({ root: f.root, stateDir: path.join(f.root, 'health-host'),
    healthCheckMs: 10, retryBaseMs: 10, start: async () => { starts++; return async () => {}; } });
  await controller.init();
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(starts, 0);
  assert.equal((await controller.handle()).phase, 'waiting');
  await controller.dispose();
});

test('Active bridge changes and channel remapping require a fresh owner selection', async t => {
  const f = await fixture(t);
  const liveRoot = path.join(f.root, 'live');
  const settingsFile = path.join(f.root, 'settings.json');
  const pointTo = bridgeConfig => fs.writeFile(settingsFile, JSON.stringify({ mode: 'existing-bridge', existingBridge: { bridgeConfig } }));
  await listSessions(f.root, { 'private:old': 'snapshot' });
  await listSessions(liveRoot, { 'group:first': 'shared', 'group:second': 'shared' });
  await fs.writeFile(path.join(liveRoot, 'config.json'), '{}');
  let activated = [];
  const c = createController({ root: f.root, stateDir: path.join(f.root, 'host'), settingsFile,
    start: async ({ root, sessionIds }) => { assert.equal(root, f.root); activated = sessionIds; return () => {}; } });
  await f.publish();
  const snapshot = await c.handle();
  assert.deepEqual(snapshot.sessions.map(s => s.id), ['snapshot']);
  await pointTo(path.join(liveRoot, 'config.json'));
  const live = await c.handle();
  assert.equal(live.sessions[0].label, '共享会话（群聊 first、群聊 second）');
  const select = { ...action(live, 'approve'), scope: chatScope, sessionIds: ['shared'] };
  await assert.rejects(c.handle({ ...select, sessionIds: ['snapshot'] }), { status: 409 });
  await listSessions(liveRoot, { 'group:first': 'shared', 'private:changed': 'shared' });
  await assert.rejects(c.handle(select), { status: 409 });
  let current = await c.handle();
  current = await c.handle({ ...action(current, 'approve'), scope: chatScope, sessionIds: ['shared'] });
  assert.deepEqual(activated, ['shared']);
  await listSessions(liveRoot, { 'private:new': 'new' });
  current = await c.handle();
  assert.deepEqual(current.sessions.map(item => item.id), ['new']);
  assert.deepEqual(current.sessionIds, ['shared']);
  const reconnect = await c.handle(action(current, 'reconnect'));
  assert.deepEqual(activated, ['shared']);
  await assert.rejects(c.handle({ ...action(reconnect, 'reconnect'), sessionIds: ['new'] }), { status: 409 });
  const add = { ...action(reconnect, 'updateSessions'), sessionIds: ['new', 'shared'] };
  const updated = await c.handle(add);
  assert.deepEqual(activated, ['new', 'shared']);
  assert.notEqual(updated.revision, current.revision);
  await assert.rejects(c.handle(add), { status: 409 });
  const clear = await c.handle({ ...action(updated, 'updateSessions'), scope: 'pairing/status', sessionIds: [] });
  assert.deepEqual(activated, []);
  for (const value of ['relative/config.json', path.join(f.root, 'missing', 'config.json'), path.join(f.root, 'request.json')]) {
    await pointTo(value);
    const invalid = await c.handle();
    assert.match(invalid.sessionsError, /无法读取/);
    assert.deepEqual(invalid.sessions, []);
    await assert.rejects(c.handle({ ...action(invalid, 'updateSessions'), scope: chatScope, sessionIds: ['snapshot'] }), { status: 409 });
  }
  assert.equal((await c.handle(action(clear, 'revoke'))).phase, 'waiting');
  await c.dispose();
});

test('Failed updates restore the previous scope, and an offline grant can reconnect after reload', async t => {
  const f = await fixture(t);
  const stateDir = path.join(f.root, 'host');
  await listSessions(f.root, { 'private:old': 'old', 'private:new': 'new' });
  await f.publish();
  let active = null;
  let offline = false;
  const make = () => createController({ root: f.root, stateDir, start: async ({ sessionIds }) => {
    assert.equal(active, null, 'two connections registered the same policy');
    if (offline || sessionIds.includes('new')) throw Error('test activation failed');
    active = [...sessionIds];
    return () => { active = null; };
  } });
  const first = make();
  const pending = await first.handle();
  const grant = await first.handle({ ...action(pending, 'approve'), scope: chatScope, sessionIds: ['old'] });
  await assert.rejects(first.handle({ ...action(grant, 'updateSessions'), sessionIds: ['new'] }), { status: 503 });
  assert.deepEqual(active, ['old']);
  assert.deepEqual((await first.handle()).sessionIds, ['old']);
  await first.dispose();
  // Older grants have no revision; still let the owner edit them after upgrade.
  const stateFile = path.join(stateDir, 'decision.json');
  const record = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  assert.deepEqual(record.grant.sessionIds, ['old']);
  delete record.grant.revision;
  await fs.writeFile(stateFile, JSON.stringify(record));
  offline = true;
  const second = make();
  await assert.rejects(second.init());
  const idle = await second.handle();
  assert.equal(idle.active, false);
  offline = false;
  const connected = await second.handle(action(idle, 'reconnect'));
  assert.equal(connected.active, true);
  assert.deepEqual(active, ['old']);
  const limited = await second.handle({ ...action(connected, 'updateSessions'), scope: 'pairing/status', sessionIds: [] });
  assert.equal(limited.active, true);
  assert.deepEqual(active, []);
  await second.dispose();
});

test('Owner decisions bind the observed key and request and survive reload', async (t) => {
  const f = await fixture(t);
  const first = f.create();
  await first.init();
  assert.equal((await first.handle()).phase, 'waiting');
  await f.publish();
  let v = await first.handle();
  assert.equal(v.phase, 'pending');
  assert.equal(v.publicKey, undefined);
  await assert.rejects(first.handle({ ...action(v, 'approve'), fingerprint: '0'.repeat(64) }), { status: 409 });
  await assert.rejects(first.handle({ ...action(v, 'approve'), scope: 'different' }), { status: 400 });
  f.nextId();
  await f.publish();
  await assert.rejects(first.handle(action(v, 'approve')), { status: 409 });
  v = await first.handle();
  assert.equal((await first.handle(action(v, 'deny'))).phase, 'waiting');
  assert.deepEqual(f.counts(), [0, 0]);
  f.nextId();
  await f.publish();
  v = await first.handle();
  f.expire();
  assert.equal((await first.handle()).phase, 'expired');
  await assert.rejects(first.handle(action(v, 'approve')), { status: 409 });
  f.nextId();
  await f.publish();
  v = await first.handle();
  const [yes, duplicate] = await Promise.allSettled([first.handle(action(v, 'approve')), first.handle(action(v, 'approve'))]);
  assert.equal(yes.value.active, true);
  assert.equal(duplicate.reason.status, 409);
  assert.deepEqual(f.counts(), [1, 0]);
  await first.dispose();
  const second = f.create();
  await second.init();
  assert.deepEqual(f.counts(), [2, 1]);
  const approved = await second.handle();
  assert.equal(approved.id, v.id);
  assert.equal(approved.active, true);
  assert.equal((await second.handle(action(approved, 'revoke'))).phase, 'waiting');
  assert.deepEqual(f.counts(), [2, 2]);
  await second.dispose();
  const third = f.create();
  await third.init();
  assert.equal((await third.handle()).phase, 'waiting');
  assert.deepEqual(f.counts(), [2, 2]);
});

test('Chat scope remains bound to owner-selected Cetvia sessions across reload and revoke', async t => {
  const f = await fixture(t);
  const id = 'demo-session';
  await fs.mkdir(path.join(f.root, 'state'));
  await fs.writeFile(path.join(f.root, 'state', 'sessions.json'), JSON.stringify({
    sessions: { 'private:sample': id, 'group:same': id, 'group:another': 'second-session', 'group:other': 'not-selected' }
  }));
  const ids = [id, 'second-session'];
  const first = f.create(ids);
  await first.init();
  await f.publish();
  const request = await first.handle();
  assert.deepEqual(request.sessions.map(x => x.id), [...ids, 'not-selected']);
  assert.equal(request.sessions[0].label, '共享会话（私聊 sample、群聊 same）');
  const consent = { ...action(request, 'approve'), scope: 'pairing/status+chat/prompt+chat/poll-v2', sessionIds: ids };
  await assert.rejects(first.handle({ ...consent, sessionIds: ['unlisted'] }), { status: 409 });
  await assert.rejects(first.handle({ ...consent, sessionIds: [id, id] }), { status: 400 });
  await assert.rejects(first.handle({ ...consent, scope: 'pairing/status' }), { status: 400 });
  const grant = await first.handle(consent);
  assert.deepEqual(grant.sessionIds, ids);
  assert.equal(grant.scope, consent.scope);
  await first.dispose();
  const second = f.create(ids);
  await second.init();
  assert.deepEqual((await second.handle()).sessionIds, ids);
  await assert.rejects(second.handle({ ...consent, action: 'revoke', sessionIds: ['not-selected'] }), { status: 409 });
  assert.equal((await second.handle({ ...consent, action: 'revoke' })).phase, 'waiting');
  assert.deepEqual(f.counts(), [2, 2]);
  await second.dispose();
});

test('Owner settings require loopback Host, same Origin and JSON for mutations', async (t) => {
  const f = await fixture(t);
  const ctrl = f.create();
  await f.publish();
  const route = makeRoute(ctrl, 'http:');
  const host = '127.0.0.1:3080';
  const origin = 'http://' + host;
  const request = (method, headers, body) => route.fetch(new Request('http://dsh.internal' + route.path, {
    method, headers: { host, ...headers }, body,
  }));
  const view = await (await request('GET')).json();
  const data = JSON.stringify({ ...action(view, 'approve'), csrf: view.csrf });
  const good = { origin, 'content-type': 'application/json', 'x-cetvia-pairing': 'settings' };
  assert.equal((await request('GET', { host: 'nonlocal.invalid' })).status, 403);
  for (const headers of [{ ...good, origin: 'http://example.test' }, { ...good, 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await request('POST', headers, data)).status, 403);
  }
  assert.equal((await request('POST', { ...good, 'content-type': 'text/plain' }, data)).status, 415);
  assert.equal((await request('POST', good, JSON.stringify(action(view, 'approve')))).status, 403);
  const desktopHeaders = { 'content-type': 'application/json' };
  assert.equal((await request('POST', desktopHeaders, JSON.stringify({ action: 'check', csrf: '0'.repeat(64) }))).status, 403);
  const check = await request('POST', desktopHeaders, JSON.stringify({ action: 'check', csrf: view.csrf }));
  assert.deepEqual(await check.json(), { settingsReady: true });
  assert.deepEqual(f.counts(), [0, 0]);
  assert.equal((await request('POST', desktopHeaders, data)).status, 200);
  assert.deepEqual(f.counts(), [1, 0]);
  await ctrl.dispose();
});

test('Persisted owner selections reach the real signed transport and scoped DSH policy', async t => {
  const { pairedCall, requestPairing } = await import('./paired-transport.mjs');
  const { startConnection } = require('./pairing/connection.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cetvia-owner-transport-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'pairing');
  const ids = ['first-session', 'second-session'];
  let policy, peer;
  await fs.mkdir(path.join(root, 'state'));
  await fs.writeFile(path.join(root, 'state', 'sessions.json'), JSON.stringify({
    sessions: { 'private:first': ids[0], 'group:second': ids[1], 'group:third': 'other' }
  }));
  const ctx = {
    connection: { createPeer({ principal }) {
      const life = new AbortController();
      peer = { principal, signal: life.signal, dispose: () => life.abort() };
      return peer;
    } },
    remoteAccess: { registerPolicy(name, implementation) { policy = implementation; return () => { policy = null; }; } },
    typertGateway: { async *stream({ namespace, method }) {
      assert.equal(namespace, 'remoteAccess');
      assert.equal(method, 'follow');
      yield { type: 'baseline', owner: false };
    } }
  };
  const controller = createController({ root, stateDir: path.join(root, 'host'), start: opts => startConnection(ctx, opts) });
  t.after(() => controller.dispose());
  await controller.init();
  const publicFingerprint = await requestPairing(directory);
  const pending = await controller.handle();
  assert.equal(pending.fingerprint, publicFingerprint);
  const consent = { ...action(pending, 'approve'), scope: 'pairing/status+chat/prompt+chat/poll-v2', sessionIds: ids };
  const grant = await controller.handle(consent);
  const status = await pairedCall('pairing/status', {}, { directory });
  assert.deepEqual(status.sessionIds, ids);
  assert.deepEqual(policy.bindings(peer.principal).map(binding => binding.resource.id).sort(), ids);
  await controller.handle(action(grant, 'revoke'));
  assert.equal(policy, null);
});

test('Web client registers the Chinese settings section with the DSH loader', async () => {
  const script = await fs.readFile(path.join(__dirname, 'pairing', 'client.js'), 'utf8');
  let plugin, section;
  vm.runInNewContext(script, { window: { __ModuleLoader__: { load(def) { assert.equal(def.id, 'cetvia-pairing'); plugin = def.factory(() => ({})); } } } });
  plugin.apply({ slots: { inject: (name, callback) => callback(), register: (info, render) => { section = { info, render }; } } });
  assert.equal(section.info.name, 'settings.section');
  assert.equal(section.info.label(), 'Cetvia 本机配对');
  assert.equal(typeof section.render, 'function');
});
