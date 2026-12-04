import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, opendir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { crc32 } from 'node:zlib';

export const mediaByteLimits = Object.freeze({
  image: 10 * 1024 * 1024,
  sticker: 1024 * 1024,
  voice: 3 * 1024 * 1024 - 4096,
});

const MAX_SIDE = 8192;
const MAX_PIXELS = 32_000_000;
const MAX_ANIMATION_PIXELS = 120_000_000;
const MAX_VOICE_SECONDS = 600;
const MAX_ENTRIES = 1000;
const MAX_INDEX_BYTES = 1024 * 1024;
const MAX_CHUNKS = 16_384;
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const STRIP_CONTROLS = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const EXTENSION = Object.freeze({
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'audio/amr': 'amr', 'audio/silk': 'silk', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
});

const failure = (code) => Object.assign(new Error(code), { code });
const invalid = () => failure('CETVIA_MEDIA_INVALID');
const unsafe = () => failure('CETVIA_MEDIA_UNSAFE_PATH');
const indexError = () => failure('CETVIA_MEDIA_INVALID_INDEX');
const sum = (bytes) => createHash('sha256').update(bytes).digest('hex');
const tag = (bytes, offset, text) => bytes.subarray(offset, offset + text.length).toString('latin1') === text;

function pixels(width, height) {
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) throw invalid();
  return width * height;
}

function png(bytes) {
  // PNG chunk layout and CRC rules from the W3C PNG specification.
  let width, height, colorType, palette = false, data = false, afterData = false;
  let declaredFrames, frames = 0, sequence = 0, pixelBudget = 0;
  let cursor = 8;
  for (let chunks = 0; chunks < MAX_CHUNKS && cursor + 12 <= bytes.length; chunks++) {
    const size = bytes.readUInt32BE(cursor);
    const end = cursor + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(cursor + 4, end)) !== bytes.readUInt32BE(end)) throw invalid();
    const type = bytes.toString('latin1', cursor + 4, cursor + 8);
    const payload = cursor + 8;
    if (type === 'IHDR') {
      if (cursor !== 8 || size !== 13) throw invalid();
      width = bytes.readUInt32BE(payload);
      height = bytes.readUInt32BE(payload + 4);
      pixels(width, height);
      const allowedDepth = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      colorType = bytes[payload + 9];
      if (!allowedDepth[colorType]?.includes(bytes[payload + 8]) ||
          bytes[payload + 10] !== 0 || bytes[payload + 11] !== 0 || bytes[payload + 12] > 1) throw invalid();
    } else if (!width || !/^[A-Za-z]{4}$/.test(type)) {
      throw invalid();
    } else if (type === 'PLTE') {
      if (palette || data || size < 3 || size > 768 || size % 3 !== 0 || colorType === 0 || colorType === 4) throw invalid();
      palette = true;
    } else if (type === 'IDAT') {
      if (afterData || (colorType === 3 && !palette)) throw invalid();
      data ||= size > 0;
    } else if (type === 'acTL') {
      if (size !== 8 || data || declaredFrames !== undefined) throw invalid();
      declaredFrames = bytes.readUInt32BE(payload);
      if (declaredFrames < 1 || declaredFrames > 512 || declaredFrames * width * height > MAX_ANIMATION_PIXELS) throw invalid();
    } else if (type === 'fcTL') {
      if (size !== 26 || declaredFrames === undefined || bytes.readUInt32BE(payload) !== sequence++ ||
          bytes[payload + 24] > 2 || bytes[payload + 25] > 1) throw invalid();
      const w = bytes.readUInt32BE(payload + 4);
      const h = bytes.readUInt32BE(payload + 8);
      pixelBudget += pixels(w, h);
      frames++;
      if (w + bytes.readUInt32BE(payload + 12) > width || h + bytes.readUInt32BE(payload + 16) > height ||
          frames > declaredFrames || pixelBudget > MAX_ANIMATION_PIXELS) throw invalid();
    } else if (type === 'fdAT') {
      if (!data || !frames || size < 5 || bytes.readUInt32BE(payload) !== sequence++) throw invalid();
    } else if (type === 'IEND') {
      if (size !== 0 || end + 4 !== bytes.length || !data || (declaredFrames ?? 0) !== frames) throw invalid();
      return { mime: 'image/png', width, height };
    } else if (type[0] === type[0].toUpperCase()) {
      throw invalid();
    }
    if (data && type !== 'IDAT') afterData = true;
    cursor = end + 4;
  }
  throw invalid();
}

function gifBlock(bytes, cursor) {
  while (cursor < bytes.length) {
    const length = bytes[cursor++];
    if (length === 0) return cursor;
    cursor += length;
  }
  throw invalid();
}

function gif(bytes) {
  if (bytes.length < 20) throw invalid();
  const width = bytes.readUInt16LE(6);
  const height = bytes.readUInt16LE(8);
  const canvas = pixels(width, height);
  let cursor = 13;
  let frames = 0;
  if (bytes[10] & 0x80) cursor += 3 * (2 << (bytes[10] & 7));
  while (cursor < bytes.length) {
    switch (bytes[cursor++]) {
      case 0x21:
        cursor = gifBlock(bytes, cursor + 1);
        break;
      case 0x2c: {
        if (cursor + 9 > bytes.length) throw invalid();
        const x = bytes.readUInt16LE(cursor);
        const y = bytes.readUInt16LE(cursor + 2);
        const w = bytes.readUInt16LE(cursor + 4);
        const h = bytes.readUInt16LE(cursor + 6);
        pixels(w, h);
        if (x + w > width || y + h > height || ++frames > 512 || frames * canvas > MAX_ANIMATION_PIXELS) throw invalid();
        const flags = bytes[cursor + 8];
        cursor += 9;
        if (flags & 0x80) cursor += 3 * (2 << (flags & 7));
        if (bytes[cursor] < 2 || bytes[cursor] > 8 || !(bytes[cursor + 1] > 0)) throw invalid();
        cursor = gifBlock(bytes, cursor + 1);
        break;
      }
      case 0x3b:
        if (frames && cursor === bytes.length) return { mime: 'image/gif', width, height };
        throw invalid();
      default:
        throw invalid();
    }
  }
  throw invalid();
}

function markerWithoutPayload(marker) {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

function jpeg(bytes) {
  let width, height, scan = false;
  let pos = 2;
  for (let blocks = 0; blocks < MAX_CHUNKS && pos < bytes.length - 1; blocks++) {
    if (bytes[pos++] !== 0xff) throw invalid();
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (marker === 0xd9 && scan && width && pos === bytes.length) return { mime: 'image/jpeg', width, height };
    if (markerWithoutPayload(marker)) continue;
    if (pos + 2 > bytes.length) throw invalid();
    const size = bytes.readUInt16BE(pos);
    if (size < 2 || pos + size > bytes.length) throw invalid();
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (size < 11 || width || bytes[pos + 2] !== 8) throw invalid();
      height = bytes.readUInt16BE(pos + 3);
      width = bytes.readUInt16BE(pos + 5);
      pixels(width, height);
      const components = bytes[pos + 7];
      if (![1, 3, 4].includes(components) || size !== 8 + 3 * components) throw invalid();
    }
    pos += size;
    if (marker !== 0xda) continue;
    if (!width || size < 8) throw invalid();
    const scanStart = pos;
    for (;;) {
      const boundary = bytes.indexOf(0xff, pos);
      if (boundary < 0 || boundary + 1 >= bytes.length) throw invalid();
      let next = boundary + 1;
      while (bytes[next] === 0xff) next++;
      if (bytes[next] === 0 || markerWithoutPayload(bytes[next])) {
        pos = next + 1;
      } else {
        if (boundary === scanStart) throw invalid();
        pos = boundary;
        scan = true;
        break;
      }
    }
  }
  throw invalid();
}

function* riffChunks(bytes, start = 12, end = bytes.length) {
  let cursor = start;
  for (let count = 0; cursor < end; count++) {
    if (count >= MAX_CHUNKS || cursor + 8 > end) throw invalid();
    const size = bytes.readUInt32LE(cursor + 4);
    const body = cursor + 8;
    const padded = body + size + (size & 1);
    if (padded > end) throw invalid();
    yield { type: bytes.toString('latin1', cursor, cursor + 4), body, size };
    cursor = padded;
  }
}

function webpDimensions(bytes, { type, body, size }) {
  if (type === 'VP8 ' && size > 10 && (bytes[body] & 1) === 0 && tag(bytes, body + 3, '\x9d\x01\x2a')) {
    return [bytes.readUInt16LE(body + 6) & 0x3fff, bytes.readUInt16LE(body + 8) & 0x3fff];
  }
  if (type === 'VP8L' && size > 5 && bytes[body] === 0x2f) {
    const value = bytes.readUInt32LE(body + 1);
    if ((value >>> 29) === 0) return [(value & 0x3fff) + 1, ((value >>> 14) & 0x3fff) + 1];
  }
  throw invalid();
}

function webp(bytes) {
  // RIFF WebP container, with PNG-style bounded pixel checks for each animation frame.
  let canvas, bitstream, animation = false, frames = 0, framePixels = 0;
  for (const chunk of riffChunks(bytes)) {
    const { type, size, body } = chunk;
    if (type === 'VP8X') {
      if (body !== 20 || size !== 10 || canvas) throw invalid();
      canvas = [1 + bytes.readUIntLE(body + 4, 3), 1 + bytes.readUIntLE(body + 7, 3)];
      pixels(...canvas);
      animation = (bytes[body] & 2) !== 0;
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (animation || bitstream) throw invalid();
      bitstream = webpDimensions(bytes, chunk);
      pixels(...bitstream);
    } else if (type === 'ANMF') {
      if (!animation || !canvas || size < 25) throw invalid();
      const x = 2 * bytes.readUIntLE(body, 3);
      const y = 2 * bytes.readUIntLE(body + 3, 3);
      const width = 1 + bytes.readUIntLE(body + 6, 3);
      const height = 1 + bytes.readUIntLE(body + 9, 3);
      framePixels += pixels(width, height);
      if (x + width > canvas[0] || y + height > canvas[1] || ++frames > 512 ||
          framePixels > MAX_ANIMATION_PIXELS || frames * canvas[0] * canvas[1] > MAX_ANIMATION_PIXELS) throw invalid();
      let frameImage = false;
      for (const sub of riffChunks(bytes, body + 16, body + size)) {
        if (sub.type !== 'VP8 ' && sub.type !== 'VP8L') continue;
        const [w, h] = webpDimensions(bytes, sub);
        if (frameImage || w !== width || h !== height) throw invalid();
        frameImage = true;
      }
      if (!frameImage) throw invalid();
    }
  }
  if (!(animation ? frames : bitstream) || (canvas && bitstream && (canvas[0] !== bitstream[0] || canvas[1] !== bitstream[1]))) {
    throw invalid();
  }
  const [width, height] = canvas ?? bitstream;
  return { mime: 'image/webp', width, height };
}

function wav(bytes) {
  let blockAlign, byteRate, data;
  for (const { type, size, body } of riffChunks(bytes)) {
    if (type === 'fmt ') {
      if (blockAlign !== undefined || size < 16) throw invalid();
      const format = bytes.readUInt16LE(body);
      const channels = bytes.readUInt16LE(body + 2);
      const frequency = bytes.readUInt32LE(body + 4);
      byteRate = bytes.readUInt32LE(body + 8);
      blockAlign = bytes.readUInt16LE(body + 12);
      const sampleBits = bytes.readUInt16LE(body + 14);
      if ((format !== 1 && format !== 3) || channels < 1 || channels > 2 ||
          frequency < 8000 || frequency > 96000 ||
          !(format === 1 ? [8, 16, 24, 32] : [32]).includes(sampleBits) ||
          blockAlign !== channels * sampleBits / 8 || byteRate !== blockAlign * frequency) throw invalid();
    } else if (type === 'data') {
      if (!blockAlign || data !== undefined || size < blockAlign || size % blockAlign !== 0) throw invalid();
      data = size;
    }
  }
  if (!byteRate || !data || data / byteRate > MAX_VOICE_SECONDS) throw invalid();
  return { mime: 'audio/wav' };
}

function silk(bytes, offset) {
  let cursor = offset + 9;
  let packets = 0;
  while (cursor + 2 <= bytes.length) {
    const count = bytes.readInt16LE(cursor);
    cursor += 2;
    if (count === -1 && packets > 0 && cursor === bytes.length) return { mime: 'audio/silk' };
    if (count < 1 || count > 1024 || cursor + count > bytes.length || ++packets > MAX_VOICE_SECONDS * 50) throw invalid();
    cursor += count;
  }
  if (!packets || cursor !== bytes.length) throw invalid();
  return { mime: 'audio/silk' };
}

function amr(bytes, wide) {
  // Frame payload byte counts per the AMR and AMR-WB frame-type tables in RFC 4867.
  const sizes = wide ? [17, 23, 32, 36, 40, 46, 50, 58, 60, 5] : [12, 13, 15, 17, 19, 20, 26, 31, 5];
  let pos = wide ? 9 : 6;
  let frames = 0;
  let hasAudio = false;
  while (pos < bytes.length) {
    const header = bytes[pos++];
    if (header & 0x83 || ++frames > MAX_VOICE_SECONDS * 50) throw invalid();
    const type = (header >> 3) & 15;
    if (type === 15 || (wide && type === 14)) continue;
    const size = sizes[type];
    if (size === undefined || pos + size > bytes.length) throw invalid();
    pos += size;
    hasAudio = true;
  }
  if (!hasAudio) throw invalid();
  return { mime: 'audio/amr' };
}

const MP3_V1_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_V2_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
function mp3(bytes) {
  let pos = 0;
  if (tag(bytes, 0, 'ID3')) {
    if (bytes.length < 10 || bytes[3] < 2 || bytes[3] > 4 ||
        Array.from(bytes.subarray(6, 10)).some(value => value >= 128)) throw invalid();
    const metadata = ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9]);
    pos = 10 + metadata + (bytes[3] === 4 && (bytes[5] & 0x10) ? 10 : 0);
  }
  let end = bytes.length;
  if (end >= 128 && tag(bytes, end - 128, 'TAG')) end -= 128;
  let frames = 0;
  let duration = 0;
  while (pos + 4 <= end) {
    const header = bytes.readUInt32BE(pos);
    const version = (header >>> 19) & 3;
    const layer = (header >>> 17) & 3;
    const sampleIndex = (header >>> 10) & 3;
    if (header >>> 21 !== 0x7ff || version === 1 || layer !== 1 || sampleIndex >= 3) throw invalid();
    const rate = [44100, 48000, 32000][sampleIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const kbps = (version === 3 ? MP3_V1_KBPS : MP3_V2_KBPS)[(header >>> 12) & 15];
    if (!kbps) throw invalid();
    const frameSize = Math.floor((version === 3 ? 144_000 : 72_000) * kbps / rate) + ((header >>> 9) & 1);
    pos += frameSize;
    frames++;
    duration += (version === 3 ? 1152 : 576) / rate;
    if (pos > end || duration > MAX_VOICE_SECONDS) throw invalid();
  }
  if (frames < 2 || pos !== end) throw invalid();
  return { mime: 'audio/mpeg' };
}

function ogg(bytes) {
  let cursor = 0;
  let pages = 0;
  let serial, rate, eos = false;
  let audio = false;
  while (cursor + 27 <= bytes.length) {
    if (eos || !tag(bytes, cursor, 'OggS') || bytes[cursor + 4] !== 0) throw invalid();
    const flags = bytes[cursor + 5];
    const segments = bytes[cursor + 26];
    const body = cursor + 27 + segments;
    if (segments === 0 || body >= bytes.length) throw invalid();
    let payload = 0;
    for (let i = cursor + 27; i < body; i++) payload += bytes[i];
    if (body + payload > bytes.length) throw invalid();
    const stream = bytes.readUInt32LE(cursor + 14);
    if (pages === 0) {
      if ((flags & 2) === 0 || (flags & 1) !== 0) throw invalid();
      if (tag(bytes, body, 'OpusHead') && bytes[cursor + 27] >= 19 && bytes[body + 8] < 16 &&
          bytes[body + 9] >= 1 && bytes[body + 9] <= 2) rate = 48000;
      else if (tag(bytes, body, '\x01vorbis') && bytes[cursor + 27] >= 30 &&
          bytes[body + 11] >= 1 && bytes[body + 11] <= 2) rate = bytes.readUInt32LE(body + 12);
      if (!(rate >= 8000 && rate <= 96000)) throw invalid();
      serial = stream;
    } else if (stream !== serial || flags & 2) {
      throw invalid();
    }
    if (bytes.readUInt32LE(cursor + 18) !== pages || flags & ~7) throw invalid();
    const granule = bytes.readBigInt64LE(cursor + 6);
    if (granule < -1n || granule > BigInt(rate * MAX_VOICE_SECONDS)) throw invalid();
    audio ||= granule > 0n;
    eos = Boolean(flags & 4);
    pages++;
    cursor = body + payload;
  }
  if (pages < 2 || !audio || !eos || cursor !== bytes.length) throw invalid();
  return { mime: 'audio/ogg' };
}

function inspect(bytes) {
  if (tag(bytes, 0, '\x89PNG\r\n\x1a\n')) return png(bytes);
  if (tag(bytes, 0, 'GIF89a') || tag(bytes, 0, 'GIF87a')) return gif(bytes);
  if (tag(bytes, 0, '\xff\xd8')) return jpeg(bytes);
  if (tag(bytes, 0, 'RIFF') && bytes.length >= 12) {
    if (bytes.readUInt32LE(4) + 8 !== bytes.length) throw invalid();
    if (tag(bytes, 8, 'WEBP')) return webp(bytes);
    if (tag(bytes, 8, 'WAVE')) return wav(bytes);
  }
  if (tag(bytes, 0, 'OggS')) return ogg(bytes);
  if (tag(bytes, 0, '#!SILK_V3')) return silk(bytes, 0);
  if (tag(bytes, 0, '\x02#!SILK_V3')) return silk(bytes, 1);
  if (tag(bytes, 0, '#!AMR-WB\n')) return amr(bytes, true);
  if (tag(bytes, 0, '#!AMR\n')) return amr(bytes, false);
  if (tag(bytes, 0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return mp3(bytes);
  throw invalid();
}

export function inspectImage(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw invalid();
  if (bytes.byteLength > mediaByteLimits.image) throw failure('CETVIA_MEDIA_TOO_LARGE');
  const info = inspect(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!info.mime.startsWith('image/')) throw invalid();
  return info;
}

function normalizeText(value, length, { optional = false, filename = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > length * 2) throw invalid();
  const text = value.normalize('NFKC').replace(STRIP_CONTROLS, '').trim();
  if (filename && /[\/\\:]/u.test(text)) throw invalid();
  if (!text && optional) return null;
  if (!text || text.length > length) throw invalid();
  return text;
}

function checkedKind(kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(mediaByteLimits, kind)) throw invalid();
  return kind;
}

function kindMatches(kind, mime) {
  return kind === 'voice' ? mime.startsWith('audio/') : mime.startsWith('image/');
}

function checkId(id) {
  if (typeof id !== 'string' || !ID.test(id)) throw invalid();
  return id;
}

async function checkDirectory(directory, create = false) {
  async function isCanonical() {
    const [stat, actual] = await Promise.all([lstat(directory), realpath(directory)]);
    if (!stat.isDirectory() || path.relative(directory, actual)) throw unsafe();
  }
  if (create) {
    const parent = path.dirname(directory);
    await checkDirectory(parent);
    try { await mkdir(directory, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  await isCanonical();
}

async function readPlain(file, limit, tooLarge = invalid) {
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || path.relative(file, await realpath(file))) throw unsafe();
  if (before.size > limit) throw tooLarge();
  const handle = await open(file, 'r');
  try {
    const current = await handle.stat({ bigint: true });
    if (!current.isFile() || current.nlink !== 1n || before.dev !== current.dev || before.ino !== current.ino ||
        before.size !== current.size || before.mtimeNs !== current.mtimeNs) throw unsafe();
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (length !== Number(before.size) || after.size !== before.size || after.mtimeNs !== before.mtimeNs) throw unsafe();
    return bytes.subarray(0, length);
  } finally {
    await handle.close();
  }
}

function publicAsset({ digest: _digest, ...record }) {
  return record;
}

function validateRecord(record, kind) {
  if (!record || typeof record !== 'object' || record.kind !== kind ||
      typeof record.id !== 'string' || !ID.test(record.id) || typeof record.digest !== 'string' || !DIGEST.test(record.digest) ||
      !Object.hasOwn(EXTENSION, record.mime) || !kindMatches(kind, record.mime) ||
      !Number.isSafeInteger(record.size) || record.size < 1 || record.size > mediaByteLimits[kind] ||
      !Number.isSafeInteger(record.createdAt) || record.createdAt < 0 ||
      normalizeText(record.name, 160, { filename: true }) !== record.name ||
      normalizeText(record.note, 128, { optional: true }) !== record.note ||
      (kind !== 'sticker' && record.note !== null) ||
      (kind === 'voice' ? record.width !== null || record.height !== null :
        !Number.isSafeInteger(record.width) || !Number.isSafeInteger(record.height) || !pixels(record.width, record.height))) {
    throw indexError();
  }
  const { id, name, note, mime, size, width, height, createdAt, digest } = record;
  return { id, kind, name, note, mime, size, width, height, createdAt, digest };
}

async function readIndex(directory, kind) {
  let bytes;
  try { bytes = await readPlain(path.join(directory, 'index.json'), MAX_INDEX_BYTES, indexError); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (value?.version !== 1 || !Array.isArray(value.items) || value.items.length > MAX_ENTRIES) throw indexError();
    const items = value.items.map(record => validateRecord(record, kind));
    if (new Set(items.map(record => record.id)).size !== items.length) throw indexError();
    return items;
  } catch {
    throw indexError();
  }
}

async function saveIndex(directory, items) {
  const value = JSON.stringify({ version: 1, items }) + '\n';
  if (Buffer.byteLength(value) > MAX_INDEX_BYTES) throw failure('CETVIA_MEDIA_LIBRARY_FULL');
  const next = path.join(directory, '.index-' + randomUUID());
  try {
    await writeFile(next, value, { flag: 'wx', mode: 0o600, flush: true });
    await rename(next, path.join(directory, 'index.json'));
  } finally {
    await unlink(next).catch(() => {});
  }
}

async function lockIndex(directory, operation) {
  // The renderer host and bundled bridge may mutate one collection. SQLite's
  // OS-level lock serializes the JSON update and is released if a process exits.
  await checkDirectory(directory);
  const file = path.join(directory, '.index-lock.sqlite');
  try { await writeFile(file, Buffer.alloc(0), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const [stat, resolved] = await Promise.all([lstat(file), realpath(file)]);
  if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, resolved)) throw unsafe();
  const lock = new DatabaseSync(file, { allowExtension: false });
  try {
    for (let attempt = 0; ; attempt++) {
      try { lock.exec('BEGIN IMMEDIATE'); break; }
      catch (error) {
        if (error.errcode !== 5) throw error;
        if (attempt === 39) throw failure('CETVIA_MEDIA_LIBRARY_BUSY');
        await sleep(25);
      }
    }
    await checkDirectory(directory);
    return await operation();
  } finally {
    lock.close();
  }
}
function fromStoredFile(directory, record) {
  return path.join(directory, record.id + '.' + EXTENSION[record.mime]);
}

function newestFirst(a, b) {
  return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
}

export async function createMediaLibrary({ local } = {}) {
  if (typeof local !== 'string' || !path.isAbsolute(local) || /^[\\/]{2}/.test(local) ||
      path.basename(local).toLowerCase() !== 'local') throw unsafe();
  const root = path.resolve(local);
  const media = path.join(root, 'media');
  const locations = Object.freeze({
    image: path.join(media, 'images'),
    sticker: path.join(root, 'stickers'),
    voice: path.join(media, 'voices'),
  });
  await checkDirectory(root);
  await checkDirectory(media, true);
  for (const directory of Object.values(locations)) await checkDirectory(directory, true);

  async function entries(kind) {
    const directory = locations[checkedKind(kind)];
    await checkDirectory(directory);
    return readIndex(directory, kind);
  }

  async function add({ kind, name, bytes, note, mime } = {}, unique = false) {
    checkedKind(kind);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw invalid();
    if (bytes.byteLength > mediaByteLimits[kind]) throw failure('CETVIA_MEDIA_TOO_LARGE');
    const label = normalizeText(name, 160, { filename: true });
    const memo = normalizeText(note, 128, { optional: true });
    if (kind !== 'sticker' && memo) throw invalid();
    const contents = Buffer.from(bytes);
    const info = inspect(contents);
    if (!kindMatches(kind, info.mime) || (mime !== undefined && mime !== info.mime)) throw invalid();
    const metadata = {
      id: randomUUID(), kind, name: label, note: memo, mime: info.mime,
      size: contents.length, width: info.width ?? null, height: info.height ?? null, createdAt: Date.now(),
      digest: sum(contents),
    };
    const directory = locations[kind];
    await checkDirectory(directory);
    return lockIndex(directory, async () => {
      const items = await readIndex(directory, kind);
      if (unique) {
        const existing = items.find(record => record.name === label && record.digest === metadata.digest);
        if (existing) return { asset: publicAsset(existing), existing: true };
      }
      if (items.length >= MAX_ENTRIES) throw failure('CETVIA_MEDIA_LIBRARY_FULL');
      const file = fromStoredFile(directory, metadata);
      await writeFile(file, contents, { flag: 'wx', mode: 0o600, flush: true });
      try { await saveIndex(directory, [...items, metadata]); }
      catch (error) {
        await unlink(file).catch(() => {});
        throw error;
      }
      return { asset: publicAsset(metadata), existing: false };
    });
  }

  async function find(id, kind) {
    checkId(id);
    const kinds = kind === undefined ? Object.keys(locations) : [checkedKind(kind)];
    for (const collection of kinds) {
      const record = (await entries(collection)).find(item => item.id === id);
      if (record) return record;
    }
    throw failure('CETVIA_MEDIA_NOT_FOUND');
  }

  async function byNote(note) {
    const wanted = normalizeText(note, 128).toLowerCase();
    const record = (await entries('sticker'))
      .filter(item => item.note !== null && item.note.toLowerCase() === wanted)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
    if (!record) throw failure('CETVIA_MEDIA_NOT_FOUND');
    return record;
  }

  async function assetBytes(record) {
    const directory = locations[record.kind];
    await checkDirectory(directory);
    const bytes = await readPlain(fromStoredFile(directory, record), mediaByteLimits[record.kind])
      .catch(error => { if (error.code === 'ENOENT') throw failure('CETVIA_MEDIA_NOT_FOUND'); throw error; });
    if (bytes.length !== record.size || sum(bytes) !== record.digest) throw failure('CETVIA_MEDIA_CONTENT_CHANGED');
    const info = inspect(bytes);
    if (info.mime !== record.mime || (info.width ?? null) !== record.width || (info.height ?? null) !== record.height) {
      throw failure('CETVIA_MEDIA_CONTENT_CHANGED');
    }
    return { asset: publicAsset(record), bytes };
  }

  async function importLocalVoices() {
    const source = path.join(root, 'voices');
    try { await checkDirectory(source); }
    catch (error) { if (error.code === 'ENOENT') return { imported: [], skipped: 0 }; throw error; }

    const imported = [];
    let skipped = 0;
    let seen = 0;
    for await (const entry of await opendir(source)) {
      if (++seen > MAX_ENTRIES) throw failure('CETVIA_MEDIA_LIBRARY_FULL');
      if (!entry.isFile() || !/\.(?:amr|silk|slk|wav|mp3|ogg|opus)$/i.test(entry.name)) {
        skipped++;
        continue;
      }
      let result;
      try {
        const bytes = await readPlain(path.join(source, entry.name), mediaByteLimits.voice);
        result = await add({ kind: 'voice', name: entry.name, bytes }, true);
      } catch (error) {
        if (!['ENOENT', 'CETVIA_MEDIA_INVALID', 'CETVIA_MEDIA_UNSAFE_PATH'].includes(error.code)) throw error;
      }
      if (result && !result.existing) imported.push(result.asset);
      else skipped++;
    }
    return { imported, skipped };
  }

  return Object.freeze({
    async importAsset(input) { return (await add(input)).asset; },
    async listAssets({ kind } = {}) {
      const kinds = kind === undefined ? Object.keys(locations) : [checkedKind(kind)];
      return (await Promise.all(kinds.map(entries))).flat().sort(newestFirst).map(publicAsset);
    },
    async getAsset(id) { return publicAsset(await find(id)); },
    async getAssetBytes(id) { return assetBytes(await find(id)); },
    async findSticker(note) { return publicAsset(await byNote(note)); },
    async resolveMedia({ kind, id, note } = {}) {
      checkedKind(kind);
      if ((id === undefined) === (note === undefined) || (note !== undefined && kind !== 'sticker')) throw invalid();
      const record = note === undefined ? await find(id, kind) : await byNote(note);
      const { bytes } = await assetBytes(record);
      return { bytes, mime: record.mime };
    },
    async deleteAsset(id) {
      const record = await find(id);
      const directory = locations[record.kind];
      await checkDirectory(directory);
      return lockIndex(directory, async () => {
        const items = await readIndex(directory, record.kind);
        if (!items.some(item => item.id === id)) throw failure('CETVIA_MEDIA_NOT_FOUND');
        const file = fromStoredFile(directory, record);
        await saveIndex(directory, items.filter(item => item.id !== id));
        await unlink(file).catch(() => {});
        return true;
      });
    },
    importLocalVoices,
  });
}
