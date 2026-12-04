import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { link, mkdir, mkdtemp, readFile, realpath, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { createMediaLibrary, mediaByteLimits } from './media-library.mjs';

const temp = fileURLToPath(new URL('../../../temp/', import.meta.url));
const error = (name) => ({ code: 'CETVIA_MEDIA_' + name });

// Small images/audio generated from synthetic color bars or silence. No file path is used as an import source.
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAGoAAQEBAAAAAAAAAAAAAAAAAAQFBwEBAQAAAAAAAAAAAAAAAAAABAYQAAAEAwgDAQAAAAAAAAAAAAECBAADEQYFEhPSFIOzolM2Q0ERAAICAgIDAQAAAAAAAAAAAAECAwUEAAYhYVRCJf/AABEIAAQABAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AMbqlUoh26rKU8gDBkF0o/CGP6DBrlXk6kytdWewLNjghuc6ChvbuGjq447SxjRMHERETLnVUVYEAVVEgAAHQA6A1XLoozyy/JRD+tY/I9qXxv8A/9k=', 'base64');
const gifHead = Buffer.from('47494638396101000100800000000000ffffff', 'hex');
const gifFrame = Buffer.from('21f90400010000002c0000000001000100000202440100', 'hex');
const gif = Buffer.concat([gifHead, gifFrame, gifFrame, Buffer.from([0x3b])]);
const webp = Buffer.from('UklGRuAAAABXRUJQVlA4WAoAAAACAAAAAwAAAwAAQU5JTQYAAAD/////AQBBTk1GSAAAAAAAAAAAAAMAAAMAAMgAAAJWUDggMAAAANABAJ0BKgQABAACADQloAJ0ugH4AAOwAP7w6Pf/ILlhdcjX/yA/5Af8gP/48gAAAEFOTUZkAAAAAAAAAAAAAgAAAgAAyAAAAFZQOCBMAAAANAIAnQEqAwADAAAANCWwAnS6AH4ogyEG/UgA/vbzSrGpwzT15N7DelH9ZSuVRlsoTg8twP/vbNf/tn7QF/8C66Kmv/gdskp3/hAgAA==', 'base64');
const apng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAABAAAAAQBPJcTWAAAACGFjVEwAAAACAAAAAYSKo+YAAAAaZmNUTAAAAAAAAAAEAAAABAAAAAAAAAAAAAEABQAAXC5E3AAAABtJREFUeJxj/MsAAswM/xgYGFjAbCiAcxzQZQBjeAJMp+kiFQAAABpmY1RMAAAAAQAAAAEAAAABAAAAAAAAAAAAAQAFAADKUJ05AAAAEGZkQVQAAAACeJxj/MvAAAAC/wD/Q5EFcgAAAABJRU5ErkJggg==', 'base64');
const ogg = Buffer.from('T2dnUwACAAAAAAAAAABQkWlLAAAAABSX1SYBE09wdXNIZWFkAQE4AUAfAAAAAABPZ2dTAAAAAAAAAAAAAFCRaUsBAAAAHuXu6AE8T3B1c1RhZ3MMAAAATGF2ZjYzLjEuMTAyAQAAABwAAABlbmNvZGVyPUxhdmM2My4xLjEwMiBsaWJvcHVzT2dnUwAE+BMAAAAAAABQkWlLAgAAAMY5tj8GBwYGBgYGCAvkuaC8hAgHxrMOxggHxrMOxggHxrMOxggHxrMOxggHxrMOxg==', 'base64');
const mp3 = Buffer.concat([Buffer.from('fffb9000','hex'), Buffer.alloc(413), Buffer.from('fffb9000','hex'), Buffer.alloc(413)]);
const amr = Buffer.concat([Buffer.from('#!AMR\n'), Buffer.from([4]), Buffer.alloc(12)]);
const silk = Buffer.concat([Buffer.from('\x02#!SILK_V3'), Buffer.from([3, 0, 12, 34, 56])]);

function riff(type, chunks) {
  const outer = Buffer.alloc(12);
  outer.write('RIFF');
  outer.write(type, 8);
  const inner = chunks.flatMap(([tag, data]) => {
    const head = Buffer.alloc(8);
    head.write(tag);
    head.writeUInt32LE(data.length, 4);
    return [head, data, Buffer.alloc(data.length % 2)];
  });
  outer.writeUInt32LE(4 + inner.reduce((count, bytes) => count + bytes.length, 0), 4);
  return Buffer.concat([outer, ...inner]);
}

function wav() {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(8000, 4);
  fmt.writeUInt32LE(16000, 8);
  fmt.writeUInt16LE(2, 12);
  fmt.writeUInt16LE(16, 14);
  return riff('WAVE', [['fmt ', fmt], ['data', Buffer.alloc(800)]]);
}

function pngChunk(type, body) {
  const result = Buffer.alloc(body.length + 12);
  result.writeUInt32BE(body.length);
  result.write(type, 4);
  body.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, result.length - 4)), result.length - 4);
  return result;
}

function png({ width = 1, height = 1, size } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const data = [
    Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.alloc(5))), pngChunk('IEND', Buffer.alloc(0)),
  ];
  if (size !== undefined) {
    const remaining = size - data.reduce((value, item) => value + item.length, 0) - 12;
    data.splice(2, 0, pngChunk('vpAg', Buffer.alloc(remaining)));
  }
  return Buffer.concat(data);
}

async function fixture(t) {
  await mkdir(temp, { recursive: true });
  const parent = await realpath(temp);
  const root = await mkdtemp(path.join(parent, 'cetvia-media-library-'));
  t.after(async () => {
    const resolved = await realpath(root);
    assert.equal(path.dirname(resolved), parent);
    assert.match(path.basename(resolved), /^cetvia-media-library-[a-z0-9]+$/i);
    await rm(resolved, { recursive: true, force: true, maxRetries: 3 });
  });
  const local = path.join(root, 'local');
  await mkdir(local);
  return { root, local, library: await createMediaLibrary({ local }) };
}

test('imports real image containers, retains animation bytes and exposes bounded metadata without filenames', async t => {
  const { local, library } = await fixture(t);
  for (const [name, bytes, mime, width] of [
    ['画布.png', png(), 'image/png', 1],
    ['动画.png', apng, 'image/png', 4],
    ['动画.webp', webp, 'image/webp', 4],
    ['动画.gif', gif, 'image/gif', 1],
    ['画布.jpg', jpeg, 'image/jpeg', 4],
  ]) {
    const item = await library.importAsset({ kind: 'image', name, bytes, mime });
    assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'height', 'id', 'kind', 'mime', 'name', 'note', 'size', 'width']);
    assert.equal(item.name, name);
    assert.equal(item.width, width);
    assert.equal(item.height, width);
    assert.equal(item.size, bytes.length);
    assert.equal(item.mime, mime);
    assert.deepEqual(await library.getAsset(item.id), item);
    assert.deepEqual(await library.getAssetBytes(item.id), { asset: item, bytes });
    assert.deepEqual(await library.resolveMedia({ kind: 'image', id: item.id }), { bytes, mime });
  }
  assert.equal((await (await createMediaLibrary({ local })).listAssets({ kind: 'image' })).length, 5);
});

test('preserves named stickers in local/stickers and finds equivalent notes deterministically', async t => {
  const { local, library } = await fixture(t);
  assert.deepEqual(await library.listAssets(), []);
  const first = await library.importAsset({ kind: 'sticker', name: '示例.gif', bytes: gif, note: '   Ｍｏｏｎ 夜  ' });
  const second = await library.importAsset({ kind: 'sticker', name: '示例.webp', bytes: webp, note: 'Moon 夜' });
  const preferred = [first, second].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
  assert.equal((await library.findSticker('moon 夜')).id, preferred.id);
  const result = await library.resolveMedia({ kind: 'sticker', note: 'MOON 夜' });
  assert.equal(result.mime, preferred.mime);
  assert.deepEqual(result.bytes, preferred === first ? gif : webp);
  await assert.rejects(library.resolveMedia({ kind: 'image', id: first.id }), error('NOT_FOUND'));
  await assert.rejects(library.resolveMedia({ kind: 'voice', note: 'moon 夜' }), error('INVALID'));

  const collection = path.join(local, 'stickers');
  const records = JSON.parse(await readFile(path.join(collection, 'index.json'), 'utf8'));
  assert.equal(records.items.length, 2);
  assert.equal(await library.deleteAsset(first.id), true);
  assert.deepEqual(await library.listAssets({ kind: 'sticker' }), [second]);
  await assert.rejects(readFile(path.join(collection, first.id + '.gif')), { code: 'ENOENT' });
  await assert.rejects(library.deleteAsset(first.id), error('NOT_FOUND'));
});

test('accepts supported audio containers and explicitly imports fixed-directory voice entries idempotently', async t => {
  const { root, local, library } = await fixture(t);
  for (const [name, bytes, mime] of [
    ['wav.wav', wav(), 'audio/wav'], ['silk.slk', silk, 'audio/silk'], ['amr.amr', amr, 'audio/amr'],
    ['mpeg.mp3', mp3, 'audio/mpeg'], ['ogg.opus', ogg, 'audio/ogg'],
  ]) {
    const asset = await library.importAsset({ kind: 'voice', name, bytes });
    assert.equal(asset.mime, mime);
    assert.equal(asset.width, null);
    assert.deepEqual(await library.resolveMedia({ kind: 'voice', id: asset.id }), { bytes, mime });
  }
  assert.deepEqual(await library.importLocalVoices(), { imported: [], skipped: 0 });
  const folder = path.join(local, 'voices');
  const outside = path.join(root, 'outside.wav');
  await mkdir(folder);
  await Promise.all([
    writeFile(path.join(folder, '有效.wav'), wav()),
    writeFile(path.join(folder, '损坏.ogg'), Buffer.from('OggS')),
    writeFile(path.join(folder, '文本.txt'), 'Demo only'),
    writeFile(outside, wav()),
  ]);
  await link(outside, path.join(folder, '外部硬链接.wav'));
  const result = await library.importLocalVoices();
  assert.equal(result.imported.length, 1);
  assert.equal(result.imported[0].name, '有效.wav');
  assert.equal(result.skipped, 3);
  assert.deepEqual(await library.importLocalVoices(), { imported: [], skipped: 4 });
  assert.deepEqual(await readFile(path.join(folder, '有效.wav')), wav());
});

test('rejects over-limit data, active document types, wrong MIME, oversized dimensions, malformed containers and paths', async t => {
  const { library } = await fixture(t);
  for (const kind of ['image', 'sticker', 'voice']) {
    await assert.rejects(library.importAsset({ kind, name: 'test', bytes: new Uint8Array(mediaByteLimits[kind] + 1) }), error('TOO_LARGE'));
  }
  for (const [name, bytes, mime] of [
    ['bad.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml'],
    ['mime.jpg', png(), 'image/jpeg'],
    ['large.png', png({ width: 6400, height: 6400 }), 'image/png'],
    ['truncated.png', png().subarray(0, -3), 'image/png'],
    ['truncated.jpg', jpeg.subarray(0, -5), 'image/jpeg'],
    ['truncated.gif', gif.subarray(0, -2), 'image/gif'],
    ['padded.webp', Buffer.concat([webp, Buffer.alloc(1)]), 'image/webp'],
    ['../outside.png', png(), 'image/png'],
    ['https://outside.test/test.png', png(), 'image/png'],
  ]) await assert.rejects(library.importAsset({ kind: 'image', name, bytes, mime }), error('INVALID'));

  for (const bytes of [ogg.subarray(0, -1), silk.subarray(0, -1), amr.subarray(0, -1), wav().subarray(0, -1), mp3.subarray(0, -1)]) {
    await assert.rejects(library.importAsset({ kind: 'voice', name: 'bad', bytes }), error('INVALID'));
  }
  await assert.rejects(library.getAsset('../../other'), error('INVALID'));
  await assert.rejects(library.resolveMedia({ kind: 'image', id: 'file://other' }), error('INVALID'));
  await assert.rejects(library.importAsset({ kind: 'image', name: 'no submitted bytes', bytes: 'https://example.test' }), error('INVALID'));
  assert.equal((await library.importAsset({ kind: 'image', name: '10 MiB', bytes: png({ size: mediaByteLimits.image }) })).size, mediaByteLimits.image);
  assert.equal((await library.importAsset({ kind: 'sticker', name: '1 MiB', bytes: png({ size: mediaByteLimits.sticker }) })).size, mediaByteLimits.sticker);
});

test('checks file digest and refuses files and collection indexes outside library ownership', async t => {
  const { root, local, library } = await fixture(t);
  const item = await library.importAsset({ kind: 'sticker', name: 'owned.png', bytes: png(), note: 'source' });
  const collection = path.join(local, 'stickers');
  const file = path.join(collection, item.id + '.png');
  const altered = png();
  altered[altered.length - 1] ^= 0xff;
  await writeFile(file, altered);
  await assert.rejects(library.getAssetBytes(item.id), error('CONTENT_CHANGED'));
  await assert.rejects(library.resolveMedia({ kind: 'sticker', note: 'source' }), error('CONTENT_CHANGED'));

  await rm(file);
  const outside = path.join(root, 'outside.png');
  await writeFile(outside, png());
  await link(outside, file);
  await assert.rejects(library.getAssetBytes(item.id), error('UNSAFE_PATH'));
  assert.equal(await library.deleteAsset(item.id), true);
  assert.deepEqual(await readFile(outside), png());
  await rm(path.join(collection, 'index.json'));
  await link(outside, path.join(collection, 'index.json'));
  await assert.rejects(library.listAssets(), error('UNSAFE_PATH'));

  const source = path.join(local, 'voices');
  await mkdir(path.join(root, 'other'));
  await symlink(path.join(root, 'other'), source, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await assert.rejects(library.importLocalVoices(), error('UNSAFE_PATH'));
  } finally {
    await (process.platform === 'win32' ? rmdir(source) : unlink(source));
  }
});

test('concurrent library instances do not lose sticker index updates', async t => {
  const { local, library: a } = await fixture(t);
  const b = await createMediaLibrary({ local });
  const added = await Promise.all(Array.from({ length: 8 }, (_, index) => (index % 2 ? a : b).importAsset({
    kind: 'sticker', name: '测试-' + index, bytes: gif, note: '备注-' + index,
  })));
  const listed = await b.listAssets({ kind: 'sticker' });
  assert.deepEqual(new Set(listed.map(item => item.id)), new Set(added.map(item => item.id)));
});

test('a separate process dying while holding the index lock releases it safely', async t => {
  const { local, library } = await fixture(t);
  await library.importAsset({ kind: 'sticker', name: '原有', bytes: gif });
  const lock = path.join(local, 'stickers', '.index-lock.sqlite');
  const ready = Promise.withResolvers();
  const source = [
    "const { DatabaseSync } = require('node:sqlite');",
    "const lock = new DatabaseSync(process.argv[1], { allowExtension: false });",
    "lock.exec('BEGIN IMMEDIATE');",
    "process.stdout.write('locked\\n');",
    "setInterval(() => {}, 1000);",
  ].join('\n');
  const child = spawn(process.execPath, ['-e', source, lock], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'exit');
  child.stdout.on('data', chunk => { if (chunk.toString().includes('locked')) ready.resolve(); });
  const guard = setTimeout(() => ready.reject(new Error('Child did not acquire test lock')), 4000);
  try {
    await ready.promise;
    await assert.rejects(library.importAsset({ kind: 'sticker', name: '争用', bytes: gif }), error('LIBRARY_BUSY'));
  } finally {
    clearTimeout(guard);
    child.kill();
    await exited;
  }
  const recovered = await library.importAsset({ kind: 'sticker', name: '恢复', bytes: gif });
  const values = await library.listAssets({ kind: 'sticker' });
  assert.equal(values.length, 2);
  assert.deepEqual(await library.getAsset(recovered.id), recovered);
});

