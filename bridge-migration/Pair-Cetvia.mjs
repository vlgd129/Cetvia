import { pairedCall, requestPairing } from './paired-transport.mjs';

try {
  switch (process.argv[2]) {
    case 'request': {
      const fingerprint = await requestPairing();
      console.log('请在五分钟内打开 DSH 设置 → Cetvia 本机配对，核对设备指纹并选择要授权的会话。');
      console.log(fingerprint);
      break;
    }
    case 'status': {
      const reply = await pairedCall('pairing/status', {});
      if (reply?.ready !== true || !Array.isArray(reply.sessionIds)) throw Error('DSH_PAIRING_UNAVAILABLE');
      console.log('DSH_PAIRING_READY 已授权会话数 ' + reply.sessionIds.length);
      break;
    }
    default: throw Error('用法：Pair-Cetvia.mjs request 或 status');
  }
} catch (error) {
  console.error(error.code === 'ENOENT' ? '本机配对尚未就绪。' : error.message);
  process.exitCode = 1;
}
