import { parseArgs } from 'node:util';
import { OneBotClientError } from '../src/channels/onebot-client.mjs';
import { probeNapCat } from '../src/channels/napcat-probe.mjs';

function count(input) {
  if (input === undefined) return 0;
  return /^[1-9]\d*$/.test(input) ? Number(input) : NaN;
}

try {
  const { values } = parseArgs({ options: {
    history: { type: 'string' }, listen: { type: 'string' }, 'check-forwards': { type: 'boolean' }
  } });
  const result = await probeNapCat({
    url: process.env.WHALE_NAPCAT_WS_URL,
    accessToken: process.env.WHALE_NAPCAT_WS_TOKEN,
    accountId: process.env.WHALE_NAPCAT_SELF_ID,
    peerId: process.env.WHALE_NAPCAT_PEER_ID,
    historyCount: count(values.history),
    listenSeconds: count(values.listen),
    checkForwards: values['check-forwards'] ?? false
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const code = error instanceof OneBotClientError ? error.code
    : error?.code?.startsWith('ERR_PARSE_ARGS_') ? 'INVALID_NAPCAT_OPTIONS' : 'NAPCAT_PROBE_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
}
