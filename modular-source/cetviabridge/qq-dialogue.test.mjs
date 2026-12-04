import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay, setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { OneBotClient } from '../../whale-framework/src/channels/onebot-client.mjs';
import { oneBotDelivery } from '../../whale-framework/src/channels/onebot-delivery.mjs';
import { planPrivateReply } from '../../whale-framework/src/channels/private-reply-plan.mjs';
import { createVerifiedQqEvents } from '../../whale-framework/src/gateway/upstream-events.mjs';
import { openMessageDatabase } from '../../whale-framework/src/storage/message-database.mjs';
import { Outbox } from '../../whale-framework/src/storage/outbox.mjs';
import { startQqDialogue } from './qq-dialogue.mjs';

const modules = { OneBotClient, oneBotDelivery, planPrivateReply, createVerifiedQqEvents, openMessageDatabase, Outbox };
const now = 1_795_600_000_000;
const bot = 9000;
const owner = 9001;
const peer = 9002;

function packet(message_id, extra = {}) {
  return { message_id, time: now / 1000, self_id: bot, user_id: owner,
    post_type: 'message', message_type: 'private', sender: { user_id: owner },
    message: [{ type: 'text', data: { text: `fixture ${message_id}` } }], ...extra };
}

async function until(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail('Fixture did not reach expected state');
    await delay(5);
  }
}

async function fixture(t, hooks = {}) {
  const packageRoot = await mkdtemp(fileURLToPath(new URL('../.qq-dialogue-test-', import.meta.url)));
  const sockets = [];
  const requests = [];
  const prompts = [];
  const dialogues = [];
  const sends = () => requests.filter(request => request.action === 'send_private_msg');
  const options = { enabled: true, provider: 'onebot', botQQ: bot, ownerQQ: owner, whitelist: [peer],
    connection: { url: 'ws://127.0.0.1:3001/', accessToken: 'fixture-only-token' }, packageRoot };

  class Socket extends EventTarget {
    readyState = 0;

    constructor(url) {
      super();
      assert.equal(new URL(url).searchParams.get('access_token'), 'fixture-only-token');
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      });
    }

    receive(payload) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) }));
    }

    send(text) {
      assert.equal(this.readyState, 1);
      const request = JSON.parse(text);
      requests.push(request);
      queueMicrotask(() => {
        if (this.readyState !== 1) return;
        const response = request.action === 'get_login_info' ? { user_id: hooks.account ?? bot }
          : request.action === 'send_private_msg' ? { message_id: -800 } : null;
        assert.ok(response, `Unexpected OneBot action ${request.action}`);
        if (request.action === 'send_private_msg' && hooks.disconnectOnSend) this.close();
        else this.receive({ echo: request.echo, data: response, status: 'ok', retcode: 0 });
      });
    }

    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }

  const dsh = {
    async health() { return { ok: true }; },
    async accountStatus() { return { status: hooks.signedOut ? 'signed-out' : 'credential-stored' }; },
    async reply(request) {
      prompts.push(request);
      if (hooks.reply) return hooks.reply(request);
      return { text: 'fixture answer' };
    },
  };
  async function start(overrides = {}) {
    const dialogue = await startQqDialogue({ ...options, dsh, ...overrides }, {
      modules, WebSocketImpl: Socket, clock: () => now,
    });
    dialogues.push(dialogue);
    return dialogue;
  }
  t.after(async () => {
    try { await Promise.all(dialogues.map(dialogue => dialogue.close())); }
    finally { await rm(packageRoot, { recursive: true, force: true, maxRetries: 5 }); }
  });
  return { packageRoot, start, sockets, requests, prompts, sends,
    emit: (...events) => events.forEach(event => sockets.at(-1).receive(event)) };
}

test('opt-in is required and disabled or invalid settings create no storage or connection', async t => {
  const f = await fixture(t);
  const disabled = await f.start({ enabled: false, dsh: null });
  assert.deepEqual(disabled.state(), { enabled: false, ready: false, state: 'disabled', lastOutcome: null });
  await assert.rejects(f.start({ ownerQQ: bot }), { code: 'CETVIA_QQ_DIALOGUE_CONFIG_INVALID' });
  await assert.rejects(f.start({ connection: { url: 'ws://example.invalid:3001' } }), { code: 'CETVIA_QQ_DIALOGUE_CONFIG_INVALID' });
  assert.deepEqual(await readdir(f.packageRoot), []);
  assert.deepEqual(f.sockets, []);
});

test('approved private text has a fresh package-local DSH context and one plain reply', async t => {
  const f = await fixture(t);
  const dialogue = await f.start();
  await until(() => dialogue.state().ready);
  const incoming = packet(1, { user_id: peer, sender: { user_id: peer } });
  f.emit(incoming, incoming);
  await until(() => dialogue.state().lastOutcome === 'confirmed');
  assert.deepEqual(f.requests.map(request => request.action), ['get_login_info', 'get_login_info', 'send_private_msg']);
  assert.deepEqual(f.sends()[0].params, { user_id: peer, message: [{ type: 'text', data: { text: 'fixture answer' } }] });
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0].text, /"fixture 1"/);
  assert.equal(f.prompts[0].cwd, path.join(f.packageRoot, 'local', 'cetviabridge', 'qq-dsh-workspace'));
  assert.equal(Object.hasOwn(f.prompts[0], 'sessionId'), false);

  await dialogue.close();
  assert.ok(f.sockets.every(socket => socket.readyState === 3));
  const reopened = await f.start();
  await until(() => reopened.state().ready);
  f.emit(incoming, packet(2));
  await until(() => reopened.state().lastOutcome === 'confirmed');
  assert.deepEqual(f.prompts.map(prompt => prompt.text.split('\n').at(-1)), ['"fixture 1"', '"fixture 2"']);
  assert.equal(f.sends().length, 2);
});

test('a second worker using the same package and bot cannot claim the active sender', async t => {
  const f = await fixture(t);
  const dialogue = await f.start();
  await until(() => dialogue.state().ready);
  await assert.rejects(f.start(), { code: 'CETVIA_QQ_LEDGER_UNAVAILABLE' });
  assert.equal(f.sockets.length, 1);
  f.emit(packet(101));
  await until(() => dialogue.state().lastOutcome === 'confirmed');
  assert.equal(f.sends().length, 1);
});

test('events from a mismatched account and unauthenticated DSH stay unavailable', async t => {
  const wrong = await fixture(t, { account: 9999 });
  const wrongDialogue = await wrong.start();
  await until(() => wrongDialogue.state().state === 'account-mismatch');
  wrong.emit(packet(3));
  assert.equal(wrongDialogue.state().ready, false);
  assert.deepEqual(wrong.prompts, []);

  const signedOut = await fixture(t, { signedOut: true });
  const signedOutDialogue = await signedOut.start();
  await until(() => signedOutDialogue.state().state === 'dsh-login-required');
  signedOut.emit(packet(4));
  await tick();
  assert.equal(signedOutDialogue.state().ready, false);
  assert.deepEqual(signedOut.prompts, []);
  assert.deepEqual(signedOut.sends(), []);
});

test('unlisted, self, group, stale, malformed and multimedia packets do not reach DSH', async t => {
  const f = await fixture(t);
  const dialogue = await f.start();
  await until(() => dialogue.state().ready);
  f.emit(packet(4, { user_id: 9999, sender: { user_id: 9999 } }),
    packet(5, { user_id: bot, sender: { user_id: bot } }), packet(6, { post_type: 'message_sent' }),
    packet(7, { message_type: 'group', group_id: 100 }), packet(8, { group_id: 100 }),
    packet(9, { time: now / 1000 - 181 }), packet(10, { time: now / 1000 + 31 }),
    packet(11, { sender: { user_id: peer } }), packet(12, { target_id: peer }),
    packet(13, { message: [{ type: 'text', data: { text: 'fixture' } }, { type: 'image', data: {} }] }),
    packet(14, { message: '[CQ:image,file=fixture]' }), packet(15, { message: 'x\u0000x' }),
    packet(16, { message: ' '.repeat(4001) }), packet(17));
  await until(() => dialogue.state().lastOutcome === 'confirmed');
  assert.deepEqual(f.prompts.map(prompt => prompt.text.split('\n').at(-1)), ['"fixture 17"']);
  assert.equal(f.sends().length, 1);
  f.emit(packet(18, { self_id: 9999 }));
  await until(() => dialogue.state().state === 'account-mismatch');
  assert.equal(f.prompts.length, 1);
});

test('long replies allow eight pending messages in arrival order and suppress queued duplicates', async t => {
  const gate = Promise.withResolvers();
  let first = true;
  const f = await fixture(t, { async reply(request) {
    if (first) {
      first = false;
      await Promise.race([gate.promise, new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true }))]);
    }
    return { text: 'fixture answer' };
  } });
  const dialogue = await f.start();
  await until(() => dialogue.state().ready);
  f.emit(packet(20));
  await until(() => f.prompts.length === 1);
  f.emit(...Array.from({ length: 10 }, (_, index) => packet(index + 21)), packet(21));
  await tick();
  assert.equal(f.prompts.length, 1);
  gate.resolve();
  await until(() => f.sends().length === 9);
  assert.deepEqual(f.prompts.map(prompt => prompt.text.split('\n').at(-1)),
    Array.from({ length: 9 }, (_, index) => `"fixture ${index + 20}"`));
});

test('connection loss after send leaves an unknown receipt and never resubmits on reconnect or restart', async t => {
  const hooks = { disconnectOnSend: true };
  const f = await fixture(t, hooks);
  const first = await f.start();
  await until(() => first.state().ready);
  f.emit(packet(30));
  await until(() => first.state().lastOutcome === 'unknown');
  await until(() => first.state().ready);
  f.emit(packet(30));
  await tick();
  await first.close();
  hooks.disconnectOnSend = false;
  const reopened = await f.start();
  await until(() => reopened.state().ready);
  f.emit(packet(30), packet(31));
  await until(() => reopened.state().lastOutcome === 'confirmed');
  assert.deepEqual(f.prompts.map(prompt => prompt.text.split('\n').at(-1)), ['"fixture 30"', '"fixture 31"']);
  assert.equal(f.sends().length, 2);
});

test('connection generation and shutdown cancel pending work before any QQ write', async t => {
  const stopper = new AbortController();
  const f = await fixture(t, { async reply({ signal }) {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return { text: 'late response' };
  } });
  const dialogue = await f.start({ signal: stopper.signal });
  await until(() => dialogue.state().ready);
  f.emit(packet(40), packet(41));
  await until(() => f.prompts.length === 1);
  f.sockets.at(-1).close();
  await until(() => dialogue.state().ready);
  f.emit(packet(42));
  await until(() => f.prompts.length === 2);
  stopper.abort();
  await dialogue.close();
  assert.equal(dialogue.state().state, 'closed');
  assert.deepEqual(f.prompts.map(prompt => prompt.text.split('\n').at(-1)), ['"fixture 40"', '"fixture 42"']);
  assert.ok(f.prompts.every(prompt => prompt.signal.aborted));
  assert.deepEqual(f.sends(), []);
});
