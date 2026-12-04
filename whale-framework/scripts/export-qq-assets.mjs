import { link, lstat, mkdtemp, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { OneBotClientError } from '../src/channels/onebot-client.mjs';
import { collectQqAssets, compareQqAssets, summarizeQqAssets } from '../src/channels/qq-assets.mjs';
import { readQqAssetSnapshot, resolveQqAssetLocalPath } from '../src/channels/qq-asset-snapshot-file.mjs';

function fail(code) {
  throw new OneBotClientError(code);
}

async function checkedOutput(value) {
  const file = resolveQqAssetLocalPath(value);
  let output;
  try {
    output = path.join(resolveQqAssetLocalPath(await realpath(path.dirname(file))), path.basename(file));
    await lstat(output);
  } catch (error) {
    if (output && error.code === 'ENOENT') return output;
    if (error instanceof OneBotClientError) throw error;
    fail('QQ_ASSETS_OUTPUT_FAILED');
  }
  fail('QQ_ASSETS_OUTPUT_EXISTS');
}

async function publishSnapshot(file, snapshot) {
  let stagingDirectory, stagingFile;
  try {
    stagingDirectory = await mkdtemp(path.join(path.dirname(file), '.whale-qq-assets-'));
    stagingFile = path.join(stagingDirectory, 'snapshot');
    await writeFile(stagingFile, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await link(stagingFile, file);
  } catch (error) {
    fail(error.code === 'EEXIST' ? 'QQ_ASSETS_OUTPUT_EXISTS' : 'QQ_ASSETS_OUTPUT_FAILED');
  } finally {
    if (stagingFile) await unlink(stagingFile).catch(() => {});
    if (stagingDirectory) await rmdir(stagingDirectory).catch(() => {});
  }
}

try {
  const { values } = parseArgs({ options: {
    output: { type: 'string' }, compare: { type: 'string' }, against: { type: 'string' },
    'emoji-count': { type: 'string' }, 'diff-output': { type: 'string' }, 'require-match': { type: 'boolean' }
  } });
  const { output, compare, against, 'emoji-count': limit, 'diff-output': diffOutput, 'require-match': requireMatch } = values;
  let result;
  if (output !== undefined && compare === undefined && against === undefined && diffOutput === undefined && requireMatch === undefined) {
    const file = await checkedOutput(output);
    const emojiCount = limit === undefined ? 300 : (/^[1-9]\d*$/.test(limit) ? Number(limit) : NaN);
    const snapshot = await collectQqAssets({
      url: process.env.WHALE_QQ_ASSETS_WS_URL, accessToken: process.env.WHALE_QQ_ASSETS_WS_TOKEN,
      accountId: process.env.WHALE_QQ_ASSETS_SELF_ID, emojiCount
    });
    result = { status: 'exported', ...summarizeQqAssets(snapshot) };
    await publishSnapshot(file, snapshot);
  } else if (output === undefined && compare !== undefined && against !== undefined && limit === undefined) {
    const file = diffOutput === undefined ? null : await checkedOutput(diffOutput);
    const [baseline, candidate] = await Promise.all([readQqAssetSnapshot(compare), readQqAssetSnapshot(against)]);
    result = { status: 'compared', ...compareQqAssets(baseline, candidate) };
    if (file) await publishSnapshot(file, { schemaVersion: 1, status: 'compared',
      ...compareQqAssets(baseline, candidate, { includeDetails: true }) });
    if (requireMatch && result.acceptance.status === 'blocked') process.exitCode = 2;
  } else fail('INVALID_QQ_ASSETS_OPTIONS');
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const code = error instanceof OneBotClientError ? error.code
    : typeof error?.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS_') ? 'INVALID_QQ_ASSETS_OPTIONS' : 'QQ_ASSETS_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
}
