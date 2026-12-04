import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { OneBotClientError } from './onebot-client.mjs';

const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

export function resolveQqAssetLocalPath(value) {
  if (typeof value !== 'string' || !value.trim() || /^(?:[\\/]{2}|\w+:\/\/)/.test(value)) {
    throw new OneBotClientError('INVALID_QQ_ASSETS_PATH');
  }
  const resolved = path.resolve(value);
  if (/^[\\/]{2}/.test(resolved)) throw new OneBotClientError('INVALID_QQ_ASSETS_PATH');
  return resolved;
}

export async function readQqAssetSnapshot(value) {
  const file = resolveQqAssetLocalPath(value);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > MAX_SNAPSHOT_BYTES) throw new OneBotClientError('INVALID_QQ_ASSETS_SNAPSHOT_FILE');
    const payload = await readFile(resolveQqAssetLocalPath(await realpath(file)));
    if (payload.length > MAX_SNAPSHOT_BYTES) throw new OneBotClientError('INVALID_QQ_ASSETS_SNAPSHOT_FILE');
    return JSON.parse(payload.toString('utf8'));
  } catch (error) {
    if (error instanceof OneBotClientError) throw error;
    throw new OneBotClientError('INVALID_QQ_ASSETS_SNAPSHOT_FILE');
  }
}
