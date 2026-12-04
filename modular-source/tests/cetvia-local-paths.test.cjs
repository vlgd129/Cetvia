const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { prepareDesktopPaths, readConfiguredBridgeOrigin } = require('../electron/cetvia-local-paths.cjs')

function fixture(t) {
  const parent = path.resolve(__dirname, '..')
  const root = fs.mkdtempSync(path.join(parent, '.paths-test-'))
  assert.equal(path.dirname(root), parent)
  t.after(() => {
    assert.equal(path.relative(root, fs.realpathSync.native(root)), '')
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}

test('all packaged desktop data is created under the bundled Cetvia local directory', t => {
  const packageRoot = fixture(t)
  const executablePath = path.join(packageRoot, 'Cetvia.exe')
  const paths = prepareDesktopPaths({ app: { isPackaged: true }, env: {}, executablePath })
  assert.equal(paths.local, path.join(packageRoot, 'local'))
  for (const key of ['userData', 'sessionData', 'logs', 'crashDumps', 'temp']) {
    assert.ok(fs.statSync(paths[key]).isDirectory())
    assert.ok(paths[key].startsWith(paths.local + path.sep))
  }
  for (const key of ['chatFile', 'asrFile', 'watchWindow', 'captureMark']) {
    assert.ok(paths[key].startsWith(paths.local + path.sep))
    assert.ok(!fs.existsSync(paths[key]))
  }
  assert.equal(paths.bridgeOrigin, undefined)
  assert.equal(paths.bridgeTokenFile, undefined)
  assert.equal(paths.bridgeConfigFile, undefined)
})

test('legacy bridge addresses must be configured explicitly and remain on loopback', t => {
  const sourceRoot = fixture(t)
  const paths = entries => prepareDesktopPaths({ app: { isPackaged: false }, env: entries, sourceRoot })
  assert.equal(paths({ CETVIA_CONSOLE_BRIDGE_ORIGIN: 'http://example.test:1234' }).bridgeOrigin, undefined)
  assert.equal(paths({ CETVIA_CONSOLE_BRIDGE_ORIGIN: 'http://127.0.0.1:34000/' }).bridgeOrigin, 'http://127.0.0.1:34000')
  assert.equal(paths({ WC_BRIDGE_URL: 'http://127.0.0.1:34000/' }).bridgeOrigin, undefined)
  assert.equal(paths({ CETVIA_CONSOLE_TOKEN_FILE: 'relative-token' }).bridgeTokenFile, undefined)
  const tokenFile = path.join(sourceRoot, 'fixture-token')
  assert.equal(paths({ CETVIA_CONSOLE_TOKEN_FILE: tokenFile }).bridgeTokenFile, tokenFile)
  assert.ok(!fs.existsSync(tokenFile))
})

test('a redirected local directory is refused before creating desktop data', t => {
  const sourceRoot = fixture(t)
  const other = fixture(t)
  fs.symlinkSync(other, path.join(sourceRoot, 'local'), 'junction')
  assert.throws(() => prepareDesktopPaths({ app: { isPackaged: false }, env: {}, sourceRoot }),
    /CETVIA_DATA_DIRECTORY_REDIRECTED/)
  assert.deepEqual(fs.readdirSync(other), [])
})

test('the login form receives only a configured loopback origin', async t => {
  const root = fixture(t)
  const local = path.join(root, 'local')
  fs.mkdirSync(local)
  const config = path.join(local, 'cetvia-config.json')
  assert.equal(await readConfiguredBridgeOrigin(local), undefined)
  const save = (mode, origin) => fs.writeFileSync(config, JSON.stringify({
    mode, existingBridge: { origin, bridgeConfig: path.join(root, 'not-read.json'), token: 'fixture-secret' },
  }))
  save('existing-bridge', 'http://127.0.0.1:3100/')
  assert.equal(await readConfiguredBridgeOrigin(local), 'http://127.0.0.1:3100')
  save('existing-bridge', 'http://127.0.0.1:3100/user-token')
  assert.equal(await readConfiguredBridgeOrigin(local), undefined)
  save('bundled-dsh', 'http://127.0.0.1:3100')
  assert.equal(await readConfiguredBridgeOrigin(local), undefined)
})
