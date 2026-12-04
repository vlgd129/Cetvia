import { createHash, randomBytes } from 'node:crypto';
import { lstat, open, readFile, realpath, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStickerCollection } from './stickers.mjs';

const MAX = 1024 * 1024;
const fault = code => Object.assign(new Error(code), { code });
const rejected = code => ({ status: 'rejected', serverConfirmed: false, code });
const unknown = () => ({ status: 'unknown', serverConfirmed: false, code: 'STICKER_DELIVERY_UNKNOWN' });

async function json(response) {
  const bytes = await limited(response, 64 * 1024);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

async function limited(response, max = MAX) {
  if (!response.body || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel(); throw fault('STICKER_TOO_LARGE');
  }
  const reader = response.body.getReader();
  let size = 0;
  const parts = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw fault('STICKER_TOO_LARGE');
      parts.push(value);
    }
    return Buffer.concat(parts, size);
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

async function plainDirectory(directory) {
  await mkdir(directory, { recursive: true });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(directory, await realpath(directory))) {
    throw fault('STICKER_LOCAL_PATH_INVALID');
  }
}

/** Sends user images to DSH only. There are no QQ sending endpoints in this adapter. */
export function createStickerDshDelivery({ local, getAccess, inspectImage, fetchImpl = fetch, bundledSend } = {}) {
  if (!path.isAbsolute(local ?? '') || path.basename(local).toLowerCase() !== 'local' ||
      typeof getAccess !== 'function' || typeof inspectImage !== 'function') throw fault('STICKER_CONFIGURATION_INVALID');
  return async function deliver({ sticker, bytes, requestId, deliveryContext } = {}) {
    let access;
    try { access = await getAccess(); } catch { return rejected('STICKER_BRIDGE_NOT_CONFIGURED'); }
    if (access.origin !== deliveryContext?.origin || (access.scope ?? '') !== deliveryContext?.scope) {
      return rejected('STICKER_CONTEXT_CHANGED');
    }
    try {
      if (!bytes) {
        const url = new URL(sticker?.url);
        if (url.protocol !== 'https:' || url.hostname !== 'p.qpic.cn' || url.username || url.password || url.port || url.hash) {
          return rejected('STICKER_IMAGE_UNAVAILABLE');
        }
        const response = await fetchImpl(url.href, { redirect: 'error', signal: AbortSignal.timeout(12000),
          headers: { accept: 'image/png,image/gif,image/webp' } });
        if (!response.ok) { await response.body?.cancel(); return rejected('STICKER_IMAGE_UNAVAILABLE'); }
        bytes = await limited(response);
      }
      bytes = Buffer.from(bytes);
      if (!bytes.length || bytes.length > MAX) return rejected('STICKER_TOO_LARGE');
      const info = inspectImage(bytes);
      if (!['image/png', 'image/gif', 'image/webp'].includes(info.mime)) return rejected('STICKER_IMAGE_UNAVAILABLE');
      if (bundledSend) return await bundledSend({ bytes, mime: info.mime, desc: sticker.desc, requestId });
      const current = await getAccess();
      if (current.origin !== access.origin || current.key !== access.key || current.consoleToken !== access.consoleToken ||
          !/^private:[1-9]\d{0,15}$/.test(access.key ?? '')) return rejected('STICKER_CONTEXT_CHANGED');
      const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(access.origin ?? '');
      if (!match || Number(match[1]) > 65535 || !/^[\x21-\x7e]{16,512}$/.test(access.consoleToken ?? '')) {
        return rejected('STICKER_BRIDGE_NOT_CONFIGURED');
      }
      const directory = path.join(local, 'stickers', 'outbox');
      await plainDirectory(directory);
      const ext = info.mime.split('/')[1];
      const digest = createHash('sha256').update(bytes).digest('hex');
      const filename = path.join(directory, digest + '.' + ext);
      let handle;
      try {
        handle = await open(filename, 'wx', 0o600);
        await handle.writeFile(bytes); await handle.sync();
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
      finally { await handle?.close(); }
      const stat = await lstat(filename);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes.length || path.relative(filename, await realpath(filename)) ||
          createHash('sha256').update(await readFile(filename)).digest('hex') !== digest) throw fault('STICKER_LOCAL_PATH_INVALID');
      // One attempt only. An absent imageAccepted flag can mean an older bridge silently ignored the image.
      let response, result;
      try {
        response = await fetchImpl(new URL('/api/console/notify-ai', access.origin), {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
          headers: { 'content-type': 'application/json', 'x-console-token': access.consoleToken },
          body: JSON.stringify({ key: access.key, message: '[表情] ' + (sticker.desc || '表情'),
            imagePath: filename, requestId, replyTo: 'console' }),
        });
        result = await json(response);
      } catch { return unknown(); }
      if (response.status === 200 && result?.ok === true && result.key === access.key && result.imageAccepted === true) {
        const receiptId = typeof result.requestId === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(result.requestId)
          ? result.requestId : requestId;
        return { status: 'confirmed', serverConfirmed: true, receiptId, delivery: 'bridge-accepted',
          message: '表情已送达，回复会显示在聊天记录中。' };
      }
      if ([400, 401, 403, 415, 503].includes(response.status) && result?.ok === false) {
        return rejected(response.status === 503 ? 'CHAT_DSH_OFFLINE' : response.status === 401 || response.status === 403
          ? 'CHAT_BRIDGE_AUTH_FAILED' : 'STICKER_IMAGE_UNAVAILABLE');
      }
      return unknown();
    } catch (error) {
      return rejected(error?.code === 'STICKER_TOO_LARGE' || error?.code === 'CETVIA_MEDIA_TOO_LARGE'
        ? 'STICKER_TOO_LARGE' : 'STICKER_IMAGE_UNAVAILABLE');
    }
  };
}

export async function createChatStickers({ root, local, dialogue, mode, bundledOrigin = 'http://127.0.0.1:3334',
  mediaModule, fetchImpl = fetch } = {}) {
  const media = mediaModule ?? await import(pathToFileURL(path.join(root, 'cetviabridge', 'media-library.mjs')).href);
  const mediaLibrary = await media.createMediaLibrary({ local });
  let getAccess;
  if (mode === 'existing-bridge') getAccess = dialogue.stickerAccess;
  else {
    const directory = path.join(local, 'stickers');
    await plainDirectory(directory);
    const file = path.join(directory, '.instance-key');
    try {
      const handle = await open(file, 'wx', 0o600);
      try { await handle.writeFile(randomBytes(32).toString('base64url')); await handle.sync(); }
      finally { await handle.close(); }
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 || path.relative(file, await realpath(file))) throw fault('STICKER_LOCAL_PATH_INVALID');
    const secret = (await readFile(file, 'utf8')).trim();
    if (!/^[A-Za-z0-9_-]{40,80}$/.test(secret)) throw fault('STICKER_LOCAL_PATH_INVALID');
    getAccess = async () => ({ origin: bundledOrigin, consoleToken: secret, scope: 'blank-instance|user-to-dsh' });
  }
  const deliver = createStickerDshDelivery({ local, getAccess, inspectImage: media.inspectImage, fetchImpl,
    ...(mode === 'bundled-dsh' ? { bundledSend: value => dialogue.sendSticker(value) } : {}) });
  return createStickerCollection({ local, getAccess, mediaLibrary, deliver, inspectImage: media.inspectImage,
    fetchImpl: mode === 'bundled-dsh' ? async () => new Response(JSON.stringify({ ok: true, total: 0, matched: 0,
      truncated: false, stickers: [], syncedAt: null }), { headers: { 'content-type': 'application/json' } }) : fetchImpl });
}
