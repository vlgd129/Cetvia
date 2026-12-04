const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const test = require('node:test')
const { serveWallpaper } = require('../electron/cetvia-wallpaper-protocol.cjs')

test('Web project receives initial and changed scalar properties, including late listener registration', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cetvia-web-props-'))
  const page = path.join(dir, 'index.html')
  t.after(async () => { await fs.unlink(page); await fs.rmdir(dir) })
  await fs.writeFile(page, '<!doctype html><html><head></head></html>')
  const response = await serveWallpaper(new Request('cetvia-wallpaper://test/index.html'), {
    resolveAsset: async () => ({ mime: 'text/html', size: 44, path: page }),
  })
  const script = /<script>([\s\S]*?)<\/script>/.exec(await response.text())[1]
  const parent = {}
  let receive, retry
  const window = { Image: class {}, parent, addEventListener: (_, fn) => { receive = fn } }
  vm.runInNewContext(script, { window, document: { addEventListener() {} },
    setInterval(fn) { retry = fn; return 1 }, clearInterval() { retry = null } })
  const send = (values, source = parent) => receive({ source,
    data: { type: 'cetvia:global-wallpaper', action: 'properties', values } })
  const seen = []
  send({ speed: 2, tint: '0 1 0' })
  assert.equal(typeof retry, 'function')
  window.wallpaperPropertyListener = { applyUserProperties(changes) { seen.push(JSON.parse(JSON.stringify(changes))) } }
  retry()
  assert.equal(retry, null)
  send({ speed: 3, tint: '0 1 0' })
  send({ speed: 3, tint: '0 1 0' })
  send({ speed: 10 }, {})
  assert.deepEqual(seen, [{ speed: { value: 2 }, tint: { value: '0 1 0' } }, { speed: { value: 3 } }])
})
