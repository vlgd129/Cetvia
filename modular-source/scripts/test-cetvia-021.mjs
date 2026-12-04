import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const source = fileURLToPath(new URL('../', import.meta.url));
const [input = source, options, ...extra] = process.argv.slice(2);
assert.ok(!extra.length && (!options || options === '--keep'), 'Usage: test-cetvia-021.mjs [Cetvia source or unpacked package] [--keep]');
const inputRoot = await realpath(path.resolve(input));
const scratchParent = await realpath(path.dirname(inputRoot));
assert.match(inputRoot, /^d:[\\/]/i, 'Use a D: drive project or package.');
const installed = await stat(path.join(inputRoot, 'framework', 'src')).then(value => value.isDirectory(), () => false);
const framework = installed ? path.join(inputRoot, 'framework') : path.join(path.dirname(inputRoot), 'whale-framework');
const wsWrapper = pathToFileURL(path.join(framework, 'node_modules', 'ws', 'wrapper.mjs')).href;
const { WebSocketServer } = await import(wsWrapper);
const packageRoot = await mkdtemp(path.join(scratchParent, '.cetvia-021-replay-'));
const local = path.join(packageRoot, 'local');
const bridgeSource = path.join(inputRoot, 'cetviabridge');
const bridgeFiles = [
  'cetviabridge.mjs', 'qq-dialogue.mjs', 'qq-actions.mjs', 'qq-local-state.mjs',
  'media-library.mjs', 'local-tools.mjs', 'memory.mjs', 'MEOW-MEMORY-LICENSE.txt',
];
const optionalFiles = ['dsh-tools.mjs'];
function pngChunk(name, data = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}
const pngHeader = Buffer.from('00000001000000010802000000', 'hex');
const pngCore = [Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', pngHeader),
  pngChunk('IDAT', deflateSync(Buffer.from([0, 40, 160, 192])))];
const tinyPng = Buffer.concat([...pngCore, pngChunk('IEND')]);
const maxImageBytes = 10 * 1024 * 1024;
// A private ancillary chunk pads a valid synthetic PNG to the actual import boundary.
const maxPng = Buffer.concat([...pngCore,
  pngChunk('ceTv', Buffer.alloc(maxImageBytes - tinyPng.length - 12)), pngChunk('IEND')]);
assert.equal(maxPng.length, maxImageBytes);
const base64 = tinyPng.toString('base64');
const maxBase64 = maxPng.toString('base64');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bot = 900010;
const owner = 900011;
const unapproved = 900012;
const messageId = 81001;
const maxMessageId = 81002;
const maxMessageText = 'Cetvia 合成回放 · 10 MiB 上限';
const messageText = 'Cetvia 合成回放 · 图文一条';
const doubtfulText = 'Cetvia 合成回放 · 回执丢失';
const consoleToken = 'cetvia-fixture-console-token';
const oneBotToken = 'cetvia-fixture-onebot-token';

function closeServer(server) {
  server.closeAllConnections?.();
  return new Promise(resolve => server.close(resolve));
}

async function until(predicate, label, timeLimit = 5000) {
  const deadline = Date.now() + timeLimit;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await wait(30);
  }
  throw new Error(label);
}

let bridge, peer, sockets;
const seen = [];
const wrong = [];
const accepted = new Map();
const sends = () => seen.filter(packet => packet.action === 'send_private_msg');
const lookups = () => seen.filter(packet => packet.action === 'get_msg');
function onebotReply(values) { return { status: 'ok', retcode: 0, data: values }; }

try {
  const bridgeTarget = path.join(packageRoot, 'cetviabridge');
  await mkdir(bridgeTarget);
  await mkdir(local);
  await Promise.all([
    ...bridgeFiles.map(name => copyFile(path.join(bridgeSource, name), path.join(bridgeTarget, name))),
    ...optionalFiles.map(name => copyFile(path.join(bridgeSource, name), path.join(bridgeTarget, name))
      .catch(error => { if (error.code !== 'ENOENT') throw error; })),
    cp(path.join(framework, 'src'), path.join(packageRoot, 'framework', 'src'), {
      recursive: true, errorOnExist: true, force: false,
    }),
  ]);

  peer = createServer((req, res) => {
    if (req.url !== '/get_login_info' || req.method !== 'GET' ||
        req.headers.authorization !== 'Bearer ' + oneBotToken) {
      wrong.push('unexpected HTTP request from bridge');
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(onebotReply({ user_id: bot })));
  });
  sockets = new WebSocketServer({ server: peer, maxPayload: 14 * 1024 * 1024, verifyClient({ req }) {
    const endpoint = new URL(req.url, 'http://127.0.0.1');
    const valid = endpoint.pathname === '/' && endpoint.searchParams.get('access_token') === oneBotToken;
    if (!valid) wrong.push('unauthenticated WebSocket request from bridge');
    return valid;
  } });
  sockets.on('connection', socket => {
    socket.on('error', () => {});
    socket.on('message', bytes => {
      let packet;
      try { packet = JSON.parse(bytes.toString()); }
      catch { wrong.push('invalid socket packet'); socket.terminate(); return; }
      seen.push(packet);
      const answer = values => socket.send(JSON.stringify({ echo: packet.echo, ...onebotReply(values) }));
      if (packet.action === 'get_login_info') return answer({ user_id: bot, nickname: 'Fixture bot' });
      if (packet.action === 'get_version_info') return answer({ app_name: 'fixture', protocol_version: '11' });
      if (packet.action === 'send_private_msg') {
        if (packet.params.message[0]?.data?.text === doubtfulText) {
          socket.terminate(); // A send reached the peer, but no disposition was returned.
          return;
        }
        const receivedText = packet.params.message[0]?.data?.text;
        const id = receivedText === maxMessageText ? maxMessageId : messageId;
        accepted.set(id, receivedText);
        answer({ message_id: id });
        return;
      }
      if (packet.action === 'get_msg' && accepted.has(Number(packet.params.message_id))) {
        const id = Number(packet.params.message_id);
        answer({ message_type: 'private', message_id: id, self_id: bot,
          sender: { user_id: bot }, user_id: bot, target_id: owner,
          message: [{ type: 'text', data: { text: accepted.get(id) } },
            { type: 'image', data: { file_id: 'fixture-onebot-image-' + id } }],
        });
        return;
      }
      wrong.push('unexpected ' + packet.action);
      socket.send(JSON.stringify({ echo: packet.echo, status: 'failed', retcode: 100, data: null }));
    });
  });
  await once(peer.listen(0, '127.0.0.1'), 'listening');
  const address = '127.0.0.1:' + peer.address().port;
  const { startCetviaBridge } = await import(pathToFileURL(path.join(bridgeTarget, 'cetviabridge.mjs')).href);
  bridge = await startCetviaBridge({
    listenPort: 0, packageRoot,
    config: {
      ownerQQ: String(owner), consoleToken,
      oneBot: { httpOrigin: 'http://' + address, wsUrl: 'ws://' + address, accessToken: oneBotToken },
      messaging: { botQQ: String(bot), provider: 'onebot', enabled: false, toolsEnabled: true, sendingEnabled: true },
    },
  });

  const health = async () => {
    const r = await fetch('http://127.0.0.1:' + bridge.port + '/health', { signal: AbortSignal.timeout(2000) });
    assert.equal(r.status, 200);
    return r.json();
  };
  async function invoke(name, args, authorized = true) {
    const response = await fetch('http://127.0.0.1:' + bridge.port + '/api/cetvia/tools', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(authorized ? { 'x-console-token': consoleToken } : {}) },
      body: JSON.stringify({ name, args }), signal: AbortSignal.timeout(12000),
    });
    return { httpStatus: response.status, ...await response.json() };
  }

  const initial = await until(async () => {
    const data = await health();
    return data.toolsReady && data;
  }, 'Bridge tools did not become ready');
  assert.equal(initial.messagingAvailable, false);
  const denied = await invoke('importImage', { name: 'fixture.png', base64 }, false);
  assert.equal(denied.httpStatus, 401);
  assert.equal(sends().length, 0);

  const imported = await invoke('importImage', { name: 'fixture.png', base64 });
  assert.equal(imported.ok, true, JSON.stringify(imported));
  const asset = imported.result.asset ?? imported.result;
  assert.match(asset?.id ?? '', /^[a-zA-Z0-9_-]+$/);
  const segments = [{ type: 'text', text: messageText }, { type: 'image', id: asset.id }];
  const deniedTarget = await invoke('sendPrivate', { userId: String(unapproved), requestId: 'fixture-unauthorized-peer', segments });
  assert.notEqual(deniedTarget.ok, true);
  assert.equal(sends().length, 0);

  const sent = await invoke('sendPrivate', { userId: String(owner), requestId: 'fixture-confirmed-mixed', segments });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.result.status, 'confirmed');
  assert.equal(String(sent.result.messageId), String(messageId));
  assert.equal(sent.result.serverConfirmed, true);
  assert.equal(sends().length, 1);
  assert.deepEqual(sends()[0].params, { user_id: owner, message: [
    { type: 'text', data: { text: messageText } }, { type: 'image', data: { file: 'base64://' + base64 } },
  ] });
  assert.equal(lookups().length, 1);

  const maxImported = await invoke('importImage', { name: 'max-size.png', base64: maxBase64 });
  assert.equal(maxImported.ok, true, JSON.stringify(maxImported));
  const maxAsset = maxImported.result.asset ?? maxImported.result;
  assert.equal(maxAsset.size, maxImageBytes);
  const maxSent = await invoke('sendPrivate', { userId: String(owner),
    requestId: 'fixture-confirmed-ten-mib',
    segments: [{ type: 'text', text: maxMessageText }, { type: 'image', id: maxAsset.id }],
  });
  assert.equal(maxSent.ok, true, JSON.stringify(maxSent));
  assert.equal(maxSent.result.status, 'confirmed');
  assert.equal(String(maxSent.result.messageId), String(maxMessageId));
  assert.equal(maxSent.result.serverConfirmed, true);
  assert.equal(sends().length, 2);
  const maxWire = sends()[1].params;
  assert.equal(maxWire.user_id, owner);
  assert.deepEqual(maxWire.message[0], { type: 'text', data: { text: maxMessageText } });
  assert.equal(maxWire.message[1]?.type, 'image');
  assert.ok(maxWire.message[1]?.data?.file === 'base64://' + maxBase64, '10 MiB wire image must match byte for byte');
  const readback = lookups().length;
  assert.equal(readback, 2);

  const uncertainArgs = { userId: String(owner), requestId: 'fixture-write-uncertain', segments: [
    { type: 'text', text: doubtfulText }, { type: 'image', id: asset.id },
  ] };
  const uncertain = await invoke('sendPrivate', uncertainArgs);
  assert.equal(uncertain.ok, true, JSON.stringify(uncertain));
  assert.equal(uncertain.result.status, 'unknown');
  assert.equal(uncertain.result.serverConfirmed, false);
  assert.equal(sends().length, 3);
  assert.equal(lookups().length, readback);

  await until(async () => (await health()).toolsReady, 'Bridge tools failed to reconnect after test disconnect');
  const replay = await invoke('sendPrivate', uncertainArgs);
  assert.equal(sends().length, 3, JSON.stringify(replay));
  assert.equal(lookups().length, readback);
  assert.ok(replay.ok !== true || replay.result.status !== 'confirmed');
  assert.deepEqual(wrong, []);

  const report = {
    status: 'passed', runtime: installed ? 'unpacked package' : 'source fixture', messageId: sent.result.messageId,
    serverConfirmed: sent.result.serverConfirmed, textAndImageBytesMatch: true, imageSha256: digest(tinyPng),
    maxImageBytes, maxImageMessageId: maxSent.result.messageId, maxImageServerConfirmed: true, maxImageSha256: digest(maxPng),
    approvedPeerOnly: true, authenticatedEndpoint: true, confirmedReadbackCount: readback,
    unknownReceipt: uncertain.result.status, duplicateSendsAfterRetry: sends().length - 3,
  };
  console.log(JSON.stringify(report));
} finally {
  try { await bridge?.close(); } finally {
    for (const socket of sockets?.clients ?? []) socket.terminate();
    if (sockets) await new Promise(resolve => sockets.close(resolve));
    if (peer?.listening) await closeServer(peer);
    if (options !== '--keep') {
      const resolved = await realpath(packageRoot);
      assert.equal(path.dirname(resolved), scratchParent);
      assert.match(path.basename(resolved), /^\.cetvia-021-replay-[a-z0-9]+$/i);
      await rm(resolved, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
