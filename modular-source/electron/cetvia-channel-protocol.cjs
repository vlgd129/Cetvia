// Generated from bridge-migration/paired-session.mjs and paired-transport.mjs for the signed desktop archive.
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// work/bridge-migration/cetvia-channel-protocol
var cetvia_channel_protocol_exports = {};
__export(cetvia_channel_protocol_exports, {
  PairedSessionClient: () => PairedSessionClient,
  pairedCall: () => pairedCall,
  requestPairing: () => requestPairing
});
module.exports = __toCommonJS(cetvia_channel_protocol_exports);

// work/bridge-migration/paired-session.mjs
var import_node_crypto2 = require("node:crypto");
var import_promises3 = require("node:timers/promises");

// work/bridge-migration/paired-transport.mjs
var import_node_crypto = require("node:crypto");
var import_promises = require("node:fs/promises");
var import_node_path = __toESM(require("node:path"), 1);
var import_promises2 = require("node:timers/promises");
var pairingDirectory = "D:\\Cetvia\\local\\cetviabridge\\pairing";
async function checkDirectory(dir) {
  const stat = await (0, import_promises.lstat)(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || import_node_path.default.relative(dir, await (0, import_promises.realpath)(dir))) {
    throw Error("配对目录无效。");
  }
}
async function readRegular(file, limit) {
  const before = await (0, import_promises.lstat)(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > limit || import_node_path.default.relative(file, await (0, import_promises.realpath)(file))) {
    throw Error("配对文件无效。");
  }
  const handle = await (0, import_promises.open)(file, "r");
  try {
    const after = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || after.ino !== before.ino || after.dev !== before.dev || after.size > limit) {
      throw Error("配对文件已变化。");
    }
    const bytes = Buffer.alloc(after.size + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== after.size) throw Error("配对文件读取不完整。");
    return bytes.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}
async function remove(file) {
  await (0, import_promises.unlink)(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
}
async function publish(file, body) {
  const temp = import_node_path.default.join(import_node_path.default.dirname(file), "." + (0, import_node_crypto.randomUUID)() + ".tmp");
  await (0, import_promises.writeFile)(temp, JSON.stringify(body), { flag: "wx", mode: 384 });
  try {
    await (0, import_promises.rename)(temp, file);
  } finally {
    await remove(temp);
  }
}
async function identity(directory, create = false) {
  const file = import_node_path.default.join(directory, "identity.pem");
  await checkDirectory(import_node_path.default.dirname(directory));
  if (create) await (0, import_promises.mkdir)(directory, { recursive: true, mode: 448 });
  await checkDirectory(directory);
  let pem;
  try {
    pem = await readRegular(file, 1024);
  } catch (error) {
    if (!create || error.code !== "ENOENT") throw error;
    const { privateKey } = (0, import_node_crypto.generateKeyPairSync)("ed25519");
    await (0, import_promises.writeFile)(file, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 384 });
    pem = await readRegular(file, 1024);
  }
  const key = (0, import_node_crypto.createPrivateKey)(pem);
  if (key.asymmetricKeyType !== "ed25519") throw Error("本机配对身份无效。");
  return key;
}
async function requestPairing(directory = pairingDirectory) {
  const publicKey = (0, import_node_crypto.createPublicKey)(await identity(directory, true));
  await publish(import_node_path.default.join(directory, "request.json"), {
    version: 1,
    id: (0, import_node_crypto.randomUUID)(),
    createdAt: Date.now(),
    publicKey: publicKey.export({ type: "spki", format: "pem" })
  });
  return (0, import_node_crypto.createHash)("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
}
async function pairedCall(method, payload, { signal, directory = pairingDirectory } = {}) {
  signal?.throwIfAborted();
  const privateKey = await identity(directory);
  const requests = import_node_path.default.join(directory, "requests");
  const responses = import_node_path.default.join(directory, "responses");
  await Promise.all([checkDirectory(requests), checkDirectory(responses)]);
  const id = (0, import_node_crypto.randomUUID)();
  const createdAt = Date.now();
  const signature = (0, import_node_crypto.sign)(null, Buffer.from(JSON.stringify([1, id, createdAt, method, payload])), privateKey).toString("base64");
  const input = import_node_path.default.join(requests, id + ".json");
  const output = import_node_path.default.join(responses, id + ".json");
  const deadline = createdAt + 1e4;
  await publish(input, { version: 1, id, createdAt, method, payload, signature });
  try {
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      let raw;
      try {
        raw = await readRegular(output, 2 * 1024 * 1024);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (raw !== void 0) {
        const result = JSON.parse(raw);
        if (result.id !== id) throw Error("配对响应与请求不符。");
        if (result.ok !== true) {
          const code = /^[A-Z_]{2,60}$/.test(result.code) ? result.code : "DSH_PAIRING_DENIED";
          throw Object.assign(Error(code), { code });
        }
        return result.value;
      }
      await (0, import_promises2.setTimeout)(100, void 0, { signal });
    }
    throw Object.assign(Error("DSH_PAIRING_TIMEOUT"), { code: "DSH_PAIRING_TIMEOUT" });
  } finally {
    await Promise.all([remove(input), remove(output)]);
  }
}

// work/bridge-migration/paired-session.mjs
var validId = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,254}$/;
var uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
var PairedSessionClient = class {
  constructor(call = pairedCall) {
    this.call = call;
    this.authorized = /* @__PURE__ */ new Set();
    this.follows = /* @__PURE__ */ new Set();
    this.streams = /* @__PURE__ */ new Map();
    this.sessions = { prompt: (request, signal) => this.prompt(request, signal) };
    this.events = {
      follow: (id) => {
        if (typeof id === "string" && validId.test(id)) this.follows.add(id);
      },
      forget: (id) => {
        this.follows.delete(id);
        this.streams.delete(id);
      },
      mux: (_, signal) => this.eventsForSessions(signal)
    };
  }
  async refresh(signal) {
    try {
      const value = await this.call("pairing/status", {}, { signal });
      if (value?.ready !== true || !Array.isArray(value.sessionIds) || !value.sessionIds.every((id) => typeof id === "string" && validId.test(id))) throw Error("DSH_PAIRING_UNAVAILABLE");
      this.authorized = new Set(value.sessionIds);
      for (const id of this.streams.keys()) if (!this.authorized.has(id)) this.streams.delete(id);
      return value;
    } catch (error) {
      this.authorized.clear();
      this.streams.clear();
      throw error;
    }
  }
  requireSession(id) {
    if (!this.authorized.has(id)) throw Error("请在 DSH 的「Cetvia 本机配对」中授权这个小鲸会话。");
  }
  async poll(id, streamId, cursor, signal) {
    const result = await this.call("chat/poll", { sessionId: id, streamId, cursor }, { signal });
    if (!result || !uuid.test(result.streamId) || !Number.isSafeInteger(result.cursor) || result.cursor < 0 || typeof result.reset !== "boolean" || !Array.isArray(result.events) || result.reset && result.events.length || !result.reset && (result.streamId !== streamId || result.cursor < cursor)) throw Error("DSH_PAIRING_INVALID_CURSOR");
    return result;
  }
  // Establish the live baseline before DSH accepts any message, including on the first turn.
  async baseline(id, signal) {
    this.requireSession(id);
    let stream = this.streams.get(id);
    if (stream) {
      await stream.ready;
      return stream;
    }
    stream = {};
    this.streams.set(id, stream);
    stream.ready = this.poll(id, null, null, signal).then((result) => {
      if (!result.reset || result.events.length) throw Error("DSH_PAIRING_INVALID_BASELINE");
      stream.id = result.streamId;
      stream.cursor = result.cursor;
    }).catch((error) => {
      if (this.streams.get(id) === stream) this.streams.delete(id);
      throw error;
    });
    await stream.ready;
    return stream;
  }
  async checkChat(mappedIds, signal) {
    await this.refresh(signal);
    const allowed = [...new Set(mappedIds)].filter((id) => this.authorized.has(id));
    if (allowed.length === 0) throw Error("DSH_PAIRING_CHAT_REQUIRED");
    await Promise.all(allowed.map((id) => this.baseline(id, signal)));
    return allowed.length;
  }
  async prompt(request, signal) {
    const { sessionId, content } = request;
    this.requireSession(sessionId);
    if (request.mode !== "queue" || !Array.isArray(content) || content.length === 0 || !content.every((part) => part?.type === "text" && typeof part.text === "string")) {
      throw Error("本次配对仅授权文本消息。");
    }
    const text = content.map((part) => part.text).join("\n");
    if (!text.trim() || Buffer.byteLength(text) > 65536) throw Error("配对消息需为 64 KiB 以内的非空文本。");
    const requestId = request.requestId ?? (0, import_node_crypto2.randomUUID)();
    if (!uuid.test(requestId)) throw Error("本次配对消息的编号无效。");
    this.follows.add(sessionId);
    await this.baseline(sessionId, signal);
    const value = await this.call("chat/prompt", { sessionId, requestId, text }, { signal });
    if (value?.accepted !== true || value.requestId !== requestId) throw Error("DSH 未确认接收此次消息。");
    return { rpcId: requestId, result: { ok: true, value } };
  }
  async *eventsForSessions(signal) {
    while (!signal?.aborted) {
      const ids = [...this.follows].filter((id) => this.authorized.has(id));
      const batches = await Promise.allSettled(ids.map(async (sessionId) => {
        const stream = await this.baseline(sessionId, signal);
        const batch = await this.poll(sessionId, stream.id, stream.cursor, signal);
        if (this.streams.get(sessionId) !== stream || !this.follows.has(sessionId)) return [];
        stream.id = batch.streamId;
        stream.cursor = batch.cursor;
        if (batch.failure) {
          if (batch.failure.code !== "REPLY_INTERRUPTED" || !uuid.test(batch.failure.requestId)) throw Error("DSH_PAIRING_INVALID_RECEIPT");
          throw Error("DSH 已接收配对消息，但未取得完整回复。请求编号 " + batch.failure.requestId);
        }
        return batch.events.map((event) => ({ payload: { type: "session/event", sessionId, event } }));
      }));
      for (const batch of batches) if (batch.status === "fulfilled") yield* batch.value;
      const failed = batches.find((batch) => batch.status === "rejected");
      if (failed) throw failed.reason;
      await (0, import_promises3.setTimeout)(ids.length ? 300 : 750, void 0, { signal });
    }
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PairedSessionClient,
  pairedCall,
  requestPairing
});
