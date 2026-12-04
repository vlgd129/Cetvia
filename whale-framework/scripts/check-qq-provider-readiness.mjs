import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

const groupChecks = ['account', 'online', 'oneBot11', 'profile', 'friends', 'groups', 'favoriteEmoji',
  'privateHistory', 'groupHistory', 'application'];
const knownGatewayChecks = ['upstreamAccount', 'upstreamOnline', 'upstreamProtocol', 'candidateAccount',
  'candidateOnline', 'candidateVerified', 'candidateReadOnly', 'candidateApplication'];

function saneReport(report) {
  return report && typeof report === 'object' && !Array.isArray(report) &&
    typeof report.status === 'string' && report.status.length <= 32;
}

function evaluate(report) {
  if (!saneReport(report)) throw new TypeError('INVALID_DEPLOYMENT_REPORT');
  const checks = {
    independentProvider: report.providerMode === 'independent-candidate',
    readOnlyDeployment: report.readOnly === true && report.status === 'read-only-ready',
    identityAndAssets: report.backend?.status === 'ready' && report.backend?.applicationPinned === true &&
      groupChecks.every(name => report.backend?.capabilities?.[name]?.status === 'confirmed') &&
      report.backend?.assetComparison?.status === 'ready' && report.backend?.assetComparison?.required === true &&
      Array.isArray(report.backend?.assetComparison?.blockers) && report.backend.assetComparison.blockers.length === 0,
    verifiedGateway: report.gateway?.status === 'ready' &&
      knownGatewayChecks.every(name => report.gateway?.checks?.[name] === true)
  };
  const readOnlyReady = Object.values(checks).every(Boolean);
  return { status: readOnlyReady ? 'independent-read-only-ready' : 'blocked', readOnlyReady, checks };
}

try {
  const { values: { report: file } } = parseArgs({ options: { report: { type: 'string' } } });
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^(?:\\\\|\/\/)/.test(file)) {
    throw new TypeError('LOCAL_DEPLOYMENT_REPORT_REQUIRED');
  }
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw new TypeError('INVALID_DEPLOYMENT_REPORT');
  const report = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  const result = evaluate(report);
  // Read-only checks cannot establish DSH delivery, real media, or rollback.
  console.log(JSON.stringify({ ...result, cutoverAuthorized: false, checksLiveEvidence: false }, null, 2));
  if (!result.readOnlyReady) process.exitCode = 2;
} catch (error) {
  const code = ['LOCAL_DEPLOYMENT_REPORT_REQUIRED', 'INVALID_DEPLOYMENT_REPORT'].includes(error?.message)
    ? error.message : 'DEPLOYMENT_REPORT_UNREADABLE';
  console.error(JSON.stringify({ status: 'failed', code, cutoverAuthorized: false }));
  process.exitCode = 1;
}
