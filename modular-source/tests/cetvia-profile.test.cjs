const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { createCetviaProfile, birthday } = require('../electron/cetvia-profile.cjs')

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZcAAAAASUVORK5CYII=', 'base64')
const fakeNative = { createFromBuffer: body => ({ isEmpty: () => !body.subarray(0, 8).equals(PNG.subarray(0, 8)), getSize: () => ({ width: 1, height: 1 }), resize() { return this }, toPNG: () => body }) }
function fixture(t) {
  const parent = path.resolve(process.env.CETVIA_TEST_TEMP || path.join(__dirname, '../../cetvia-isolated-tests'))
  fs.mkdirSync(parent, { recursive: true })
  const root = fs.mkdtempSync(path.join(parent, 'profile-0212-'))
  const local = path.join(root, 'local')
  t.after(() => { assert.equal(path.dirname(root), parent); fs.rmSync(root, { recursive: true, force: true }) })
  const create = options => createCetviaProfile({ local, nativeImage: fakeNative, ...options })
  return { root, local, create, service: create() }
}
test('first start writes precisely empty local profile; missing fields and invalid legacy birthday safely default', async t => {
  const f = fixture(t)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.local, 'cetvia-profile.json'))), { name: '', subtitle: '', birthday: '', avatar: '' })
  assert.equal((await f.service.read()).displayName, '伙伴')
  fs.writeFileSync(path.join(f.local, 'cetvia-profile.json'), JSON.stringify({ name: '澄', birthday: '11-31' }))
  const result = await f.create().read()
  assert.deepEqual(result.profile, { name: '澄', subtitle: '', birthday: '', avatar: '' })
})
test('save persists name/subtitle/birthday, avatar in local brand, emits change and survives reopen', async t => {
  const f = fixture(t); const events = []
  f.service.onChanged(value => events.push(value))
  const saved = await f.service.save({ name: '星屿', subtitle: '一起听海', birthday: '2025-12-06', avatarDataUrl: 'data:image/png;base64,' + PNG.toString('base64') })
  assert.equal(saved.displayName, '星屿'); assert.equal(saved.profile.avatar, 'brand/avatar.png')
  assert.deepEqual(fs.readFileSync(path.join(f.local, 'brand', 'avatar.png')), PNG)
  assert.equal(events.length, 1); assert.equal(saved.avatarUrl.startsWith('data:image/png;'), true)
  assert.deepEqual((await f.create().read()).profile, saved.profile)
  const cleared = await f.service.save({ name: '', subtitle: '', birthday: '', avatarDataUrl: null })
  assert.equal(cleared.displayName, '伙伴'); assert.equal(cleared.profile.birthday, ''); assert.equal(cleared.avatarUrl, null)
  assert.equal(fs.existsSync(path.join(f.local, 'brand', 'avatar.png')), false)
})
test('invalid date/image, oversize image and stale revisions leave original configuration unchanged', async t => {
  const f = fixture(t)
  const original = await f.service.save({ name: '澄', birthday: '02-29' })
  for (const value of ['13-01', '04-31', '2025-02-29', '<script>', 42]) await assert.rejects(f.service.save({ name: 'bad', birthday: value }), /生日/)
  await assert.rejects(f.service.save({ name: 'bad', avatarDataUrl: 'data:image/png;base64,' + Buffer.from('not png').toString('base64') }), /头像/)
  await assert.rejects(f.service.save({ avatarDataUrl: 'data:image/png;base64,' + Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') }), /2MB/)
  await assert.rejects(f.service.save({ name: 'bad', revision: 'stale' }), /其他窗口/)
  assert.deepEqual((await f.service.read()).profile, original.profile)
})
test('role name follows first Markdown file, not profile display name; picker does not write until save', async t => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.local, 'roles'))
  fs.writeFileSync(path.join(f.local, 'roles', 'b.md'), 'b')
  fs.writeFileSync(path.join(f.local, 'roles', 'a.md'), 'a')
  await f.service.save({ name: '与文件名不同' })
  assert.equal((await f.service.read()).roleName, 'a')
  const image = path.join(f.root, 'selected.png'); fs.writeFileSync(image, PNG)
  const picked = await f.create({ selectAvatar: async () => image }).pick()
  assert.equal(picked.ok, true); assert.equal(fs.existsSync(path.join(f.local, 'brand')), false)
  assert.equal((await f.create({ selectAvatar: async () => null }).pick()).canceled, true)
})
test('picker preserves original PNG, oriented JPEG and WebP bytes for cropping', async t => {
  const f = fixture(t)
  const file = path.join(f.root, 'selected-avatar.png')
  const service = f.create({ selectAvatar: async () => file })
  // Solid-color 1100 × 2 images, with EXIF orientation 6 on the JPEG.
  const samples = {
    png: 'iVBORw0KGgoAAAANSUhEUgAABEwAAAACCAIAAADNft7iAAAAKklEQVR4nO3OAQkAMAgAMG8GwxrxsSwhHM6WYKduBwAAwC/ydQAAACAWDYyYAVimI7y2AAAAAElFTkSuQmCC',
    jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACBEwDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAQH/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8ApATM1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf/Z',
    webp: 'UklGRmYAAABXRUJQVlA4IFoAAADQBgCdASpMBAIAPm02mUmkIyKhIIgAgA2JaW7hdUAAe4+jLy/PbEXiCo57Yi8QVHPbEXiCo57Yi8QVHPbEPAAA/vlm/c3g5Xf//Z3f/9O7//p3f3vgAAAAAAA=',
  }
  for (const [type, encoded] of Object.entries(samples)) {
    fs.writeFileSync(file, Buffer.from(encoded, 'base64'))
    const picked = await service.pick()
    assert.equal(picked.avatarDataUrl, 'data:image/' + type + ';base64,' + encoded)
  }
  await assert.rejects(service.save({ avatarDataUrl: 'data:image/png;base64,' + samples.jpeg }), /PNG/)
  assert.equal((await service.read()).avatarUrl, null)
})
test('picker rejects oversized, unsupported, truncated and linked files without changing profile', async t => {
  const f = fixture(t)
  const file = path.join(f.root, 'selected-avatar.webp')
  const service = f.create({ selectAvatar: async () => file })
  const original = await service.read()
  for (const bytes of [Buffer.from('<svg/>'), PNG.subarray(0, 8), Buffer.from('RIFF\x40\0\0\0WEBPVP8L\x30\0\0\0\x2f')]) {
    fs.writeFileSync(file, bytes)
    await assert.rejects(service.pick(), /头像文件/)
  }
  fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024 + 1))
  await assert.rejects(service.pick(), /大小限制/)
  fs.writeFileSync(file, PNG)
  fs.linkSync(file, path.join(f.root, 'linked.png'))
  await assert.rejects(service.pick(), /本机文件路径/)
  assert.deepEqual(await service.read(), original)
})
test('only valid calendar birthdays are accepted including month-day leap dates', () => {
  assert.equal(birthday('02-29'), '02-29'); assert.equal(birthday('2000-02-29'), '2000-02-29')
  assert.throws(() => birthday('1900-02-29')); assert.throws(() => birthday('04-31'))
})
