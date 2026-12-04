import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const source = fileURLToPath(new URL('../', import.meta.url));
const stage = process.argv[2];
assert.ok(process.argv.length <= 3 && (!stage || path.isAbsolute(stage) && /^d:[\\/]/i.test(stage)));
const asar = createRequire(import.meta.url)('@electron/asar');
const records = [
  ['cetviabridge/starmap/starmap-cluster-page.js', '8733272e0d3c79d3f201116a222dcfa5a7a953b3d7fd4dd862c1b7985793b855', 'cetviabridge/starmap/starmap-cluster-page.js'],
  ['../whale-framework/portable/chat/dialogue.mjs', 'b12282807d5cd5c429df51041520266770ecced217e308c0434b3444ed422eda', 'app-core/chat/dialogue.mjs'],
  ['electron/cetvia-splash.cjs', 'bb0e203e63880522213437df77759073eef6bb950e920b29e79e55d1f381a2cb', '@asar/electron/cetvia-splash.cjs'],
  ['electron/splash.html', 'aced85a9b809c2f900895403c03b973cf8ca99fff479d59a9c640e2afd35f04e', '@asar/electron/splash.html'],
  ['build/icon.ico', '6bfd62fc5d55d882adbd7c9a11b63dad0ec3bb2715a882452c16ff32b6f448fa', 'resources/cetvia.ico'],
  ['public/icon.png', 'c3548945091ff9c9ef256838851d0a789eacae3cc1012ef0dcdbf1b254940e59', '@asar/dist/icon.png'],
  ['public/bg.jpg', 'f879b4fa1fffd8f0969e763030edb79a19a25e6b7818347dbbde6fed9cc1aee0', '@asar/dist/bg.jpg'],
  ['public/see-bg.jpg', '293cf84aa058aaadc1e65c1fcb7fb09a8ca0a8ece42211588a2ee54cd6a524d4', '@asar/dist/see-bg.jpg'],
];
const sum = bytes => createHash('sha256').update(bytes).digest('hex');
const checked = [];
for (const [file, expected, packaged] of records) {
  const sourceHash = sum(await readFile(path.join(source, file)));
  assert.equal(sourceHash, expected, 'SOURCE_REGRESSION:' + file);
  let packagedHash;
  if (stage) {
    const bytes = packaged.startsWith('@asar/')
      ? asar.extractFile(path.join(stage, 'resources/app.asar'), packaged.slice(6))
      : await readFile(path.join(stage, packaged));
    packagedHash = sum(bytes);
    assert.equal(packagedHash, expected, 'PACKAGE_REGRESSION:' + packaged);
  }
  checked.push({ file, sha256: sourceHash, ...(stage ? { packaged, packagedHash } : {}) });
}
const dashboard = await readFile(path.join(source, 'src/pages/dashboard/CetviaDashboardPage.vue'), 'utf8');
assert.ok(dashboard.includes('PIE_V1') && dashboard.includes('pieSlices') && dashboard.includes('pieArcs'), 'DASHBOARD_PIE_REGRESSION');
const star = await readFile(path.join(source, 'cetviabridge/starmap/starmap-cluster-page.js'), 'utf8');
assert.ok(['DOLLY_V1', 'RING_OFF_V1', 'ANCHOR_PANEL_V1', 'PAN_GLIDE_V1', 'clip-path .46s'].every(marker => star.includes(marker)), 'STARMAP_ANIMATION_REGRESSION');
const desktopAvatar = await readFile(path.join(source, 'public/avatar-default.png'));
const chatAvatar = await readFile(path.join(source, '../whale-framework/portable/chat/public/avatar-default.png'));
const avatarHash = sum(desktopAvatar);
assert.equal(sum(chatAvatar), avatarHash, 'NEUTRAL_AVATAR_DESKTOP_CHAT_MISMATCH');
assert.notEqual(avatarHash, 'd6ea47df91d21cab445b9e1eaf391e0ed30bad0c7ba22b01c54a121e3fa23f43', 'PERSONAL_AVATAR_RETAINED');
if (stage) {
  assert.equal(sum(asar.extractFile(path.join(stage, 'resources/app.asar'), 'dist/avatar-default.png')), avatarHash, 'NEUTRAL_AVATAR_DESKTOP_PACKAGE_MISMATCH');
  assert.equal(sum(await readFile(path.join(stage, 'app-core/chat/public/avatar-default.png'))), avatarHash, 'NEUTRAL_AVATAR_CHAT_PACKAGE_MISMATCH');
}
console.log(JSON.stringify({ status: 'passed', productVersion: '0.2.12', stage: stage ?? null, dashboardPiePreserved: true,
  starmapAnimationPreserved: true, neutralAvatar: { sha256: avatarHash, desktopAndChatIdentical: true,
    allowedChange: 'The personal default companion avatar is replaced by a neutral C mark; application/window brand icons are preserved.' }, checked }, null, 2));
