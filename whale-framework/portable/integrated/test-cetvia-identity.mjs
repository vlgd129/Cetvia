import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startChatServer } from '../chat/server.mjs';
import { createCetviaDialogue } from './dialogue.mjs';
import { createDshClient } from './dsh.mjs';
import { selectIdentity } from './identity.mjs';
import { presetDocument, presetId, presetName } from './profile.mjs';
import { readSettings } from './settings.mjs';

const host = '127.0.0.1';
const packageRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const scratchPrefix = '.cetvia-identity-check-';
const meowTables = ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules'];
const report = { status: 'failed', synthetic: true, readOnly: false, sourceUnchanged: false,
  clearToBlank: false, sessionIsolated: false, loopbackOnly: false };
let stage = 'preflight';

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function writeAsset(root, name, content) {
  const file = path.join(root, ...name.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, { flag: 'wx' });
  return file;
}

function withNewDatabase(file, configure) {
  const database = new DatabaseSync(file);
  try {
    database.exec('PRAGMA journal_mode=DELETE');
    configure(database);
  } finally {
    database.close();
  }
}

async function syntheticIdentity(root, name, keyword) {
  const identity = path.join(root, name);
  const snapshot = path.join(identity, 'snapshot');
  const marker = {
    persona: 'synthetic-persona-' + name,
    notebook: 'synthetic-notebook-' + name,
    fact: keyword + '有效记录 synthetic-fact-' + name,
    clue: keyword + '待核对线索 synthetic-clue-' + name,
  };
  await writeAsset(identity, 'persona.md', marker.persona);
  await writeAsset(identity, 'memory.md', marker.notebook);
  await writeAsset(snapshot, 'personas/persona.md', 'old-snapshot-persona-' + name);
  await writeAsset(snapshot, 'memory/notebook.md', 'old-snapshot-notebook-' + name);
  const archived = keyword + '归档事项 synthetic-archived-' + name;
  withNewDatabase(path.join(snapshot, 'memory', 'meow.db'), database => {
    for (const table of meowTables) {
      database.exec('CREATE TABLE ' + table + ' (id INTEGER PRIMARY KEY, content TEXT, status TEXT, importance INTEGER)');
    }
    const add = database.prepare('INSERT INTO fact(content,status,importance) VALUES(?,?,?)');
    add.run(marker.fact, 'active', 4);
    add.run(archived, 'archived', 4);
  });
  withNewDatabase(path.join(snapshot, 'memory', 'starmap.db'), database => {
    database.exec('CREATE TABLE memories (id INTEGER PRIMARY KEY, scope TEXT, content TEXT, importance INTEGER)');
    const add = database.prepare('INSERT INTO memories(scope,content,importance) VALUES(?,?,?)');
    add.run('owner', marker.clue, 2);
    add.run('owner', archived, 5);
    add.run('group:1', keyword + ' synthetic-group-' + name, 5);
  });
  const assets = await Promise.all([
    ['personas/persona.md', 'text'], ['memory/notebook.md', 'text'],
    ['memory/meow.db', 'sqlite'], ['memory/starmap.db', 'sqlite'],
  ].map(async ([assetName, kind]) => ({
    name: assetName, kind, sha256: digest(await readFile(path.join(snapshot, ...assetName.split('/')))),
  })));
  await writeAsset(snapshot, 'manifest.json', JSON.stringify({
    schemaVersion: 1, status: 'complete', configuration: { activeRole: 'persona' }, assets,
  }));
  return { identity, snapshot, marker };
}

async function inventory(root, directory = root, protect = false) {
  const rows = [];
  for (const name of (await readdir(directory)).sort()) {
    const full = path.join(directory, name);
    const before = await lstat(full);
    const relative = path.relative(root, full).split(path.sep).join('/');
    if (before.isDirectory()) {
      rows.push({ relative, type: 'directory', mtimeMs: before.mtimeMs });
      rows.push(...await inventory(root, full, protect));
      continue;
    }
    assert.ok(before.isFile() && before.nlink === 1);
    if (protect) await chmod(full, 0o444);
    const { size, mtimeMs, mode } = await lstat(full);
    assert.equal(mode & 0o222, 0);
    rows.push({ relative, type: 'file', size, mtimeMs, mode, sha256: digest(await readFile(full)) });
  }
  return rows;
}

async function waitFor(check, message, timeout = 7000) {
  const deadline = performance.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await wait(25);
  } while (performance.now() < deadline);
  throw new Error(message);
}

async function createConfigFixture(scratch) {
  const tools = path.join(scratch, 'tools', 'integrated');
  const framework = path.join(scratch, 'framework', 'src');
  await Promise.all([mkdir(tools, { recursive: true }), mkdir(framework, { recursive: true })]);
  await Promise.all(['identity-config.mjs', 'identity.mjs', 'settings.mjs'].map(filename =>
    copyFile(fileURLToPath(new URL(filename, import.meta.url)), path.join(tools, filename), constants.COPYFILE_EXCL)));
  const packaged = path.join(packageRoot, 'framework', 'src', 'memory-reader.mjs');
  const source = path.join(packageRoot, 'src', 'memory-reader.mjs');
  const memoryReader = await lstat(packaged).then(() => packaged, error => {
    if (error.code !== 'ENOENT') throw error;
    return source;
  });
  await copyFile(memoryReader, path.join(framework, 'memory-reader.mjs'), constants.COPYFILE_EXCL);
  return path.join(tools, 'identity-config.mjs');
}

async function configureIdentity(scratch, cli, selected) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^NODE_(?:OPTIONS|PATH|COMPILE_CACHE|V8_COVERAGE)$/i.test(key)));
  environment.NODE_DISABLE_COMPILE_CACHE = '1';
  const child = spawn(process.execPath, [cli], {
    cwd: scratch, env: environment, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 12000,
  });
  let received = '';
  let childError;
  child.stdout.setEncoding('utf8').on('data', chunk => { received = (received + chunk).slice(-16384); });
  child.stderr.resume();
  child.stdin.on('error', error => { childError ??= error; });
  child.on('error', error => { childError ??= error; });
  const closed = new Promise(resolve => child.once('close', resolve));
  async function answer(prompt, value) {
    await waitFor(() => {
      if (childError || child.exitCode !== null || child.signalCode !== null) throw new Error('IDENTITY_CLI_EXITED');
      return received.includes(prompt);
    }, 'IDENTITY_CLI_PROMPT_MISSING', 4500);
    child.stdin.write(value + '\r\n');
  }
  try {
    await answer('输入 CLEAR 恢复空白实例', selected?.identity ?? 'CLEAR');
    if (selected) {
      await answer('离线记忆快照', '');
      await answer('确认后输入 YES', 'YES');
    }
    child.stdin.end();
    assert.equal(await closed, 0);
  } catch (error) {
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    throw error;
  }
}

function loopbackFetch(origin, input, options = {}) {
  const url = new URL(input);
  assert.ok(url.origin === origin && url.hostname === host && url.protocol === 'http:');
  assert.ok(!url.username && !url.password);
  // A direct socket prevents startup proxy settings from forwarding fixture traffic.
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000);
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: options.method, headers: options.headers, signal, agent: false }, incoming => {
      const status = incoming.statusCode;
      if (options.redirect === 'error' && status >= 300 && status < 400) {
        incoming.resume();
        reject(new Error('UNEXPECTED_FIXTURE_REDIRECT'));
        return;
      }
      const headers = new Headers();
      for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
        headers.append(incoming.rawHeaders[index], incoming.rawHeaders[index + 1]);
      }
      resolve(new Response(Readable.toWeb(incoming), { status, headers }));
    });
    request.once('error', reject);
    request.end(options.body);
  });
}

async function mockDsh(workspace) {
  const launchToken = randomBytes(24).toString('base64url');
  const sessions = new Map();
  const prompts = [];
  const auth = randomBytes(24).toString('base64url');
  let origin;
  let cookie;
  let protocolErrors = 0;
  const replies = new Map();
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.socket.remoteAddress, host);
      const url = new URL(request.url, origin);
      assert.equal(url.origin, origin);
      if (request.method === 'GET') {
        assert.equal(url.pathname, '/');
        assert.ok(url.searchParams.size === 1 && url.searchParams.get('token') === launchToken);
        response.writeHead(303, { location: '/', 'set-cookie': cookie + '; Path=/; HttpOnly' }).end();
        return;
      }
      assert.equal(request.method, 'POST');
      assert.ok(request.headers.origin === origin && request.headers.cookie === cookie);
      let raw = '';
      for await (const chunk of request.setEncoding('utf8')) {
        raw += chunk;
        assert.ok(raw.length <= 131072);
      }
      const envelope = JSON.parse(raw);
      assert.equal(envelope.type, 'client-request');
      assert.equal(url.pathname, '/api/' + envelope.method);
      assert.match(envelope.rpcId, /^[a-f0-9-]{36}$/);
      const args = envelope.payload.args;
      const item = args.request;
      const method = envelope.method;
      let value;
      if (method === 'agentPresets/read') {
        assert.equal(args.agentPreset, presetId);
        value = { agentPreset: presetId, name: presetName, content: presetDocument };
      } else if (method === 'agentPresets/list') {
        value = { presets: [{ id: presetId, name: presetName }] };
      } else if (method === 'account/getState') {
        value = { status: 'credential-stored' };
      } else if (method === 'session/create') {
        assert.equal(item.agentPreset, presetId);
        assert.equal(path.relative(workspace, item.cwd), '');
        const sessionId = 'synthetic-session-' + (sessions.size + 1);
        sessions.set(sessionId, []);
        value = { sessionId, agentPreset: presetId };
      } else {
        const sessionId = method === 'session/page' ? item.address.sessionId : item.sessionId;
        const events = sessions.get(sessionId);
        assert.ok(events);
        switch (method) {
          case 'session/projections':
            value = { kind: 'sequenced', asOfSeq: events.length - 1, values: {
              agentPreset: presetId, workingDirectory: workspace, modelSelection: { next: null },
            } };
            break;
          case 'session/prompt': {
            assert.equal(item.mode, 'queue');
            const [{ text }] = item.content;
            const turn = events.length / 4 + 1;
            const reply = 'synthetic-reply-' + (prompts.length + 1);
            const add = (type, data) => events.push({
              type: 'event', event: { type, data, seq: events.length, time: Date.now() },
            });
            add('turn/start', { turn });
            add('user/message', { source: { kind: 'user', rpcId: item.requestId }, content: [{ type: 'text', text }] });
            add('assistant/message', { turn, message: { content: [{ type: 'text', text: reply }] } });
            add('turn/end', { turn, reason: { kind: 'completed' } });
            prompts.push({ sessionId, text });
            replies.set(sessionId, reply);
            value = { accepted: true };
            break;
          }
          case 'session/page':
            assert.equal(item.address.kind, 'session');
            value = { records: events.slice(0, Math.min(item.beforeSeq ?? Infinity, item.throughSeq + 1)), hasMore: false };
            break;
          default:
            throw new Error('UNEXPECTED_RPC');
        }
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        type: 'server-response', rpcId: envelope.rpcId, result: { ok: true, value },
      }));
    } catch {
      protocolErrors++;
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  origin = 'http://' + host + ':' + server.address().port;
  cookie = 'dsh-auth-' + createHash('sha256').update(new URL(origin).host).digest('base64url') + '=' + auth;
  return {
    origin, launchToken, prompts, sessions, replies, get protocolErrors() { return protocolErrors; },
    close() {
      return new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}

async function openChat(local, mock, workspace, oldCookie) {
  const settings = await readSettings(local);
  const selection = await selectIdentity(local, settings.identity);
  const dialogue = await createCetviaDialogue({
    local, ...selection,
    openRuntime() {
      return { loginUrl: mock.origin + '/?token=' + mock.launchToken, workspaceDirectory: workspace,
        exited: new Promise(() => {}), close() {} };
    },
    createClient() {
      return createDshClient({
        origin: mock.origin, launchToken: mock.launchToken, presetId, timeoutMs: 2000, replyTimeoutMs: 3000, pollIntervalMs: 10,
      }, { fetchImpl: (input, options) => loopbackFetch(mock.origin, input, options) });
    },
  });
  let service;
  try {
    const code = randomBytes(24).toString('base64url');
    service = await startChatServer({ port: 0, code, dialogue, runtime: 'cetvia', setupOrigin: mock.origin });
    const base = new URL(service.url);
    const request = (route, init) => loopbackFetch(base.origin, new URL(route, base), { redirect: 'error', ...init });
    const state = await request('api/state', { headers: oldCookie ? { cookie: oldCookie } : {} });
    assert.equal(state.status, 401);
    await state.body?.cancel();
    const headers = { origin: base.origin, 'content-type': 'application/json' };
    const unlock = await request('api/unlock', { method: 'POST', headers, body: JSON.stringify({ code }) });
    assert.equal(unlock.status, 200);
    const auth = unlock.headers.get('set-cookie');
    assert.ok(auth?.includes('HttpOnly'));
    await unlock.body?.cancel();
    headers.cookie = auth.split(';', 1)[0];
    async function status() {
      const result = await request('api/state', { headers });
      assert.equal(result.status, 200);
      return result.json();
    }
    return {
      cookie: headers.cookie, status,
      async send(text) {
        const sent = await request('api/send', { method: 'POST', headers, body: JSON.stringify({ text }) });
        assert.equal(sent.status, 200);
        await sent.body?.cancel();
        return waitFor(async () => {
          const state = await status();
          if (state.error || (state.delivery === 'accepted-no-reply' && !state.busy)) throw new Error('SYNTHETIC_CHAT_FAILED');
          return !state.busy && state.delivery === 'reply-observed' ? state : null;
        }, 'SYNTHETIC_REPLY_TIMEOUT');
      },
      async close() { await Promise.all([service.close(), dialogue.close()]); },
    };
  } catch (error) {
    await Promise.allSettled([service?.close(), dialogue.close()]);
    throw error;
  }
}

function assertVisibleHistory(state, currentIdentity, texts) {
  assert.equal(state.identity, currentIdentity);
  assert.deepEqual(state.messages.map(item => item.text), texts);
}

function assertPrompt(prompt, selected) {
  if (selected) {
    for (const content of Object.values(selected.marker)) assert.ok(prompt.includes(content));
  } else {
    assert.ok(prompt.includes('尚未填写人格卡或导入记忆'));
    assert.ok(!/synthetic-(?:persona|notebook|fact|clue)-/.test(prompt));
  }
  assert.ok(!/(?:synthetic-(?:archived|group)-|old-snapshot-)/.test(prompt));
}

async function run() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.argv.length, 2);
  assert.match(packageRoot, /^d:[\\/].+/i);
  assert.equal(path.relative(packageRoot, await realpath(packageRoot)), '');
  const scratch = await mkdtemp(path.join(packageRoot, scratchPrefix));
  let mock;
  let active;
  let before;
  let sources;
  try {
    const local = path.join(scratch, 'local');
    const workspace = path.join(local, 'workspace');
    sources = path.join(scratch, 'synthetic-sources');
    await mkdir(workspace, { recursive: true });
    const [cli, first, second] = await Promise.all([
      createConfigFixture(scratch), syntheticIdentity(sources, 'a', '灯塔'), syntheticIdentity(sources, 'b', '云石'),
    ]);
    before = await inventory(sources, sources, true);
    mock = await mockDsh(workspace);
    let previousCookie;
    async function open(currentIdentity, messages) {
      active = await openChat(local, mock, workspace, previousCookie);
      previousCookie = active.cookie;
      const state = await waitFor(async () => {
        const result = await active.status();
        return result.connected && result.messages.length >= messages.length ? result : null;
      }, 'SYNTHETIC_CHAT_NOT_CONNECTED');
      assertVisibleHistory(state, currentIdentity, messages);
    }
    async function close() {
      await active.close();
      active = undefined;
    }
    async function send(text, selected, history) {
      const state = await active.send(text);
      const prompt = mock.prompts.at(-1);
      assertPrompt(prompt.text, selected);
      assertVisibleHistory(state, selected ? 'whale' : 'blank', [...history, text, mock.replies.get(prompt.sessionId)]);
      return { sessionId: prompt.sessionId, texts: state.messages.map(message => message.text) };
    }
    async function attach(selected) {
      await configureIdentity(scratch, cli, selected);
      const { identity } = await readSettings(local);
      assert.equal(identity.mode, 'read-only');
      assert.equal(path.relative(identity.bridgeRoot, selected.identity), '');
      assert.equal(path.relative(identity.snapshotRoot, selected.snapshot), '');
    }

    stage = 'blank';
    assert.equal((await readSettings(local)).identity, null);
    await open('blank', []);
    const blank = await send('初始空白对话', null, []);
    await close();

    stage = 'attach-a';
    await attach(first);
    await open('whale', []);
    const firstRun = await send('还记得灯塔吗？', first, []);
    assert.ok(!mock.prompts.at(-1).text.includes(second.marker.persona));
    await close();
    report.readOnly = true;

    stage = 'attach-b';
    await attach(second);
    await open('whale', []);
    const secondRun = await send('还记得云石吗？', second, []);
    assert.ok(!mock.prompts.at(-1).text.includes(first.marker.persona));
    await close();

    stage = 'clear';
    await configureIdentity(scratch, cli, null);
    assert.equal((await readSettings(local)).identity, null);
    await open('blank', blank.texts);
    const cleared = await send('清除后还是空白对话', null, blank.texts);
    assert.equal(cleared.sessionId, blank.sessionId);
    await close();
    report.clearToBlank = true;

    stage = 'reattach-a';
    await attach(first);
    await open('whale', firstRun.texts);
    const restored = await send('再次查询灯塔', first, firstRun.texts);
    assert.equal(restored.sessionId, firstRun.sessionId);
    await close();
    assert.equal(new Set([blank.sessionId, firstRun.sessionId, secondRun.sessionId]).size, 3);
    assert.equal(mock.sessions.size, 3);
    assert.equal(mock.prompts.length, 5);
    assert.equal(mock.protocolErrors, 0);
    report.sessionIsolated = true;
    report.loopbackOnly = true;

    stage = 'source-integrity';
    assert.deepEqual(await inventory(sources), before);
    report.sourceUnchanged = true;
    report.sourceFiles = before.filter(row => row.type === 'file').length;
    report.sessions = mock.sessions.size;
    report.promptCount = mock.prompts.length;
  } finally {
    try {
      await active?.close();
      await mock?.close();
    } finally {
      const actual = await realpath(scratch);
      assert.equal(path.relative(scratch, actual), '');
      assert.equal(path.dirname(actual), packageRoot);
      assert.match(path.basename(actual), /^\.cetvia-identity-check-[a-z0-9]+$/i);
      for (const file of before ?? []) {
        if (file.type === 'file') await chmod(path.join(sources, ...file.relative.split('/')), 0o600);
      }
      await rm(actual, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

try {
  await run();
  report.status = 'passed';
} catch (error) {
  report.stage = stage;
  report.error = /^[_A-Z0-9]{3,80}$/.test(error?.code ?? error?.message ?? '') ? error.code ?? error.message : 'ACCEPTANCE_CHECK_FAILED';
  process.exitCode = 1;
}
console.log(JSON.stringify(report));
