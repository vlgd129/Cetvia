const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')
const { propertyDefinitions, propertyValues, mergePropertyPatch } = require('./cetvia-wallpaper-properties.cjs')

const images = { '.png': 'image/png', '.apng': 'image/apng', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp' }
const videos = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg' }
const webAssets = { ...images, ...videos, '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css',
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.vert': 'text/plain', '.frag': 'text/plain', '.glsl': 'text/plain', '.txt': 'text/plain', '.ico': 'image/x-icon' }
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const unsafePath = () => Error('壁纸路径无效，或包含链接及重定向目录。')
const extension = value => path.extname(value).toLowerCase()
const absolute = value => {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw unsafePath()
  return path.resolve(value)
}

function relativeParts(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.startsWith('\\')) throw unsafePath()
  const parts = value.split(/[\\/]/)
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[\x00-\x1f\x7f<>:"|?*]|[. ]$/u.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) throw unsafePath()
  }
  return parts
}

async function statOwned(target, directory = false) {
  const st = await fs.lstat(target)
  if ((directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) ||
      path.relative(target, await fs.realpath(target))) throw unsafePath()
  return st
}

async function withFile(target, read) {
  const before = await statOwned(target)
  const handle = await fs.open(target, 'r')
  try {
    const actual = await handle.stat()
    if (!actual.isFile() || actual.nlink !== 1 || actual.ino !== before.ino || actual.dev !== before.dev ||
        path.relative(target, await fs.realpath(target))) throw unsafePath()
    return await read(handle, actual)
  } finally { await handle.close() }
}

async function jsonFile(file) {
  return withFile(file, async (handle, stat) => {
    if (stat.size > 1024 * 1024) throw Error('壁纸项目的描述文件过大。')
    const bytes = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== stat.size) throw Error('壁纸描述文件正在修改，请再试一次。')
    return JSON.parse(bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, ''))
  })
}

function mediaSignature(buffer, ext) {
  const tag = (offset, length) => buffer.toString('latin1', offset, offset + length)
  const hex = width => buffer.subarray(0, width).toString('hex')
  if (ext === '.jpg' || ext === '.jpeg') return hex(3) === 'ffd8ff'
  if (ext === '.png' || ext === '.apng') return hex(8) === '89504e470d0a1a0a'
  if (ext === '.gif') return ['GIF87a', 'GIF89a'].includes(tag(0, 6))
  if (ext === '.webp') return tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP'
  if (ext === '.bmp') return tag(0, 2) === 'BM'
  if (ext === '.webm') return hex(4) === '1a45dfa3' && buffer.includes(Buffer.from('webm'))
  if (ext === '.ogv') return tag(0, 4) === 'OggS' && buffer.includes(Buffer.from('theora'))
  if (ext === '.mov' && ['moov', 'mdat', 'wide', 'free'].includes(tag(4, 4))) return true
  if (tag(4, 4) !== 'ftyp' || buffer.length < 16) return false
  const brands = [tag(8, 4)]
  for (let index = 16; index + 4 <= Math.min(buffer.readUInt32BE(0), buffer.length); index += 4) brands.push(tag(index, 4))
  if (ext === '.avif') return brands.some(brand => brand === 'avif' || brand === 'avis')
  return brands.some(brand => /^(?:iso.|mp4.|avc1|M4V |MSNV|qt  |dash|3g..)$/.test(brand)) &&
    !brands.some(brand => /^(?:avif|avis|mif1|heic)$/.test(brand))
}

async function validMedia(target) {
  const ext = extension(target)
  if (!(images[ext] || videos[ext])) return false
  return withFile(target, async (handle, stat) => {
    const header = Buffer.alloc(Math.min(stat.size, 4096))
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    return mediaSignature(header.subarray(0, bytesRead), ext)
  })
}

async function copyRegular(source, destination) {
  await withFile(source, async (input, before) => {
    const output = await fs.open(destination, 'wx', 0o600)
    try {
      await pipeline(input.createReadStream({autoClose: false}), output.createWriteStream({autoClose: true}))
      const after = await input.stat()
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw Error('导入期间壁纸文件发生了变化，请重试。')
    } finally { await output.close() }
  })
}

async function copyWebProject(source, target) {
  await statOwned(source, true)
  const entries = await fs.readdir(source, {withFileTypes: true})
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const from = path.join(source, ...relativeParts(entry.name))
    const to = path.join(target, entry.name)
    if (entry.isSymbolicLink()) throw unsafePath()
    if (entry.isDirectory()) {
      await fs.mkdir(to)
      await copyWebProject(from, to)
    } else if (entry.isFile() && webAssets[extension(entry.name)]) {
      await copyRegular(from, to)
    }
  }
}

function publicItem(item) {
  if (!item || !idPattern.test(item.id) || !['image','video','web','scene'].includes(item.kind) ||
      !['file','workshop','workshop-preview'].includes(item.source) || typeof item.name !== 'string') throw unsafePath()
  if (item.kind === 'scene') {
    if (item.source !== 'workshop' || typeof item.projectPath !== 'string' || !path.isAbsolute(item.projectPath)) throw unsafePath()
    if (!item.entry) return {id:item.id, kind:item.kind, name:item.name, source:item.source, url:''}
  }
  const resource = relativeParts(item.entry).map(encodeURIComponent).join('/')
  return {id: item.id, kind: item.kind, name: item.name, source: item.source, url: 'cetvia-wallpaper://' + item.id + '/' + resource}
}

async function projectItem(folder) {
  let project
  try { project = await jsonFile(path.join(folder, 'project.json')) }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) throw Error('请选择含有有效 project.json 的 Wallpaper Engine 项目文件夹。')
    throw error
  }
  if (!project || typeof project !== 'object') throw Error('Wallpaper Engine 项目描述无效。')
  const type = String(project.type || '').toLowerCase()
  const name = typeof project.title === 'string' && project.title.trim() ? project.title.trim().slice(0, 180) : path.basename(folder)
  const parts = project.file ? relativeParts(project.file) : []
  const entry = parts.join('/')
  if (type === 'web') {
    if (!['.htm','.html'].includes(extension(entry))) throw Error('网页壁纸需要可读取的本地 HTML 入口。')
    await statOwned(path.join(folder, ...parts))
    return {kind:'web', name, source:'workshop', entry}
  }
  if (type === 'video') {
    if (!videos[extension(entry)] || !await validMedia(path.join(folder, ...parts))) throw Error('视频壁纸的入口文件缺失或格式不受支持。')
    return {kind:'video', name, source:'workshop', entry}
  }
  if (type === 'scene') {
    const packages = [
      ...(extension(entry) === '.pkg' ? [entry] : []),
      'scene.pkg',
    ]
    let packageFile
    for (const candidate of [...new Set(packages)]) {
      try {
        await statOwned(path.join(folder, ...relativeParts(candidate)))
        packageFile = candidate
        break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    if (!packageFile) throw Error('Wallpaper Engine Scene 项目缺少有效的 .pkg 场景数据。')
    const candidates = []
    if (project.preview) candidates.push(relativeParts(project.preview).join('/'))
    candidates.push('preview.jpg')
    let preview
    for (const candidate of [...new Set(candidates)]) {
      try {
        if (images[extension(candidate)] && await validMedia(path.join(folder, ...relativeParts(candidate)))) {
          preview = candidate
          break
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    return {kind:'scene', name, source:'workshop', projectPath:await fs.realpath(folder), ...(preview ? {entry:preview} : {})}
  }
  const candidates = []
  // Some extracted scene projects include a ready-to-play video next to the package.
  for (const file of await fs.readdir(folder, {withFileTypes: true})) {
    if (file.isFile() && videos[extension(file.name)]) candidates.push(file.name)
  }
  candidates.sort()
  if (project.preview) candidates.push(relativeParts(project.preview).join('/'))
  for (const candidate of candidates) {
    const target = path.join(folder, ...relativeParts(candidate))
    try {
      if (await validMedia(target)) return {kind: videos[extension(candidate)] ? 'video' : 'image', name, source:'workshop-preview', entry:candidate}
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  throw Error('此 Wallpaper Engine ' + (type === 'scene' ? 'Scene（PKG）' : type === 'application' ? 'Application' : '项目') +
    ' 需要原生引擎。请选择其导出视频、有效预览图或网页壁纸。')
}

function createWallpaperStore(directory) {
  const root = absolute(directory)
  const selected = path.join(root, 'selection.json')
  let writes = Promise.resolve()
  function serialize(operation) {
    const next = writes.then(operation)
    writes = next.catch(() => {})
    return next
  }
  async function selection() {
    try {
      const value = await jsonFile(selected)
      publicItem(value)
      return value
    } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  const digest = value => createHash('sha256').update(value).digest('hex')
  async function readPropertyState(id) {
    const item = await selection()
    if (!item || item.id !== id) throw Error('当前壁纸已更改，请重新打开壁纸参数。')
    if (item.kind !== 'web' && item.kind !== 'scene') return {snapshot:{id, definitions:[], values:{}}}
    const folder = item.kind === 'scene' ? item.projectPath : path.join(root, id)
    await statOwned(folder, true)
    const project = await jsonFile(path.join(folder, 'project.json'))
    const definitions = propertyDefinitions(project)
    // Older scene selections already have the source path. Web projects before 0.2.16 keep
    // project.json in their imported copy, including the Steam ID for published wallpapers.
    let identity
    if (item.kind === 'scene') identity = 'scene:' + path.normalize(item.projectPath).toLowerCase()
    else if (/^\d{5,20}$/.test(String(project.workshopid ?? ''))) identity = 'web-workshop:' + project.workshopid
    else identity = 'web:' + (item.propertyProjectKey || digest(JSON.stringify(project)))
    const file = path.join(root, 'properties-' + digest(identity) + '.json')
    let saved
    try { saved = await jsonFile(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
    return {file, snapshot:{id, definitions, values:propertyValues(definitions, saved)}}
  }
  async function retire(item) {
    if (!item || !idPattern.test(item.id)) return
    const folder = path.join(root, item.id)
    try {
      const realRoot = await fs.realpath(root)
      await statOwned(folder, true)
      if (path.relative(realRoot, await fs.realpath(folder)) === item.id) await fs.rm(folder, {recursive:true, force:true})
    } catch { /* An active media stream may retain the file until its window closes. */ }
  }
  async function install(source, item) {
    createOwnDirectory(root)
    const previous = await selection()
    const id = randomUUID()
    const folder = path.join(root, id)
    const temporary = path.join(root, '.selection-' + id + '.tmp')
    await fs.mkdir(folder)
    try {
      if (item.kind === 'web') {
        const relativeStore = path.relative(source, root)
        const storeOutsideSource = relativeStore === '..' || relativeStore.startsWith('..' + path.sep) || path.isAbsolute(relativeStore)
        if (!storeOutsideSource) throw Error('请选择独立的壁纸项目目录。')
        await copyWebProject(source, folder)
      } else if (item.kind === 'scene') {
        if (item.entry) {
          const destination = path.join(folder, ...relativeParts(item.entry))
          await fs.mkdir(path.dirname(destination), {recursive:true})
          await statOwned(path.dirname(destination), true)
          await copyRegular(path.join(item.projectPath, ...relativeParts(item.entry)), destination)
          if (!await validMedia(destination)) throw Error('场景预览图格式无效。')
        }
      } else {
        const destination = path.join(folder, ...relativeParts(item.entry))
        await fs.mkdir(path.dirname(destination), {recursive:true})
        await statOwned(path.dirname(destination), true)
        await copyRegular(source, destination)
        if (!await validMedia(destination)) throw Error('文件内容与所选壁纸媒体格式不匹配。')
      }
      const installed = {...item, id}
      const response = publicItem(installed)
      await fs.writeFile(temporary, JSON.stringify(installed), {flag:'wx', mode:0o600})
      await fs.rename(temporary, selected)
      await retire(previous)
      return response
    } catch (error) {
      await fs.unlink(temporary).catch(() => {})
      await retire({id})
      throw error
    }
  }
  return {
    importMedia(input) { return serialize(async () => {
      const source = absolute(input)
      const ext = extension(source)
      if (!images[ext] && !videos[ext]) throw Error('请选择图片、GIF 或可播放的视频文件。')
      if (!await validMedia(source)) throw Error('文件内容与所选壁纸媒体格式不匹配。')
      return install(source, {kind: videos[ext] ? 'video' : 'image', name: path.basename(source), source:'file', entry:'wallpaper' + ext})
    }) },
    importWorkshop(input) { return serialize(async () => {
      const folder = absolute(input)
      await statOwned(folder, true)
      const item = await projectItem(folder)
      if (item.kind === 'web') item.propertyProjectKey = digest(folder.toLowerCase())
      return install(item.kind === 'web' || item.kind === 'scene' ? folder : path.join(folder, ...relativeParts(item.entry)), item)
    }) },
    async current() {
      const item = await selection()
      return item ? publicItem(item) : null
    },
    async sceneProject(id) {
      const item = await selection()
      if (!item || item.id !== id || item.kind !== 'scene') return null
      await statOwned(item.projectPath, true)
      return item.projectPath
    },
    properties(id) {
      return serialize(async () => (await readPropertyState(id)).snapshot)
    },
    updateProperties(id, patch, apply) { return serialize(async () => {
      const {file, snapshot} = await readPropertyState(id)
      const {definitions, values:before} = snapshot
      const values = mergePropertyPatch(definitions, before, patch)
      const changedKeys = Object.keys(values).filter(key => before[key] !== values[key])
      if (!file || !changedKeys.length) return snapshot
      const select = source => Object.fromEntries(changedKeys.map(key => [key, source[key]]))
      const overrides = Object.fromEntries(definitions.filter(def =>
        Object.hasOwn(def, 'defaultValue') && def.defaultValue !== values[def.key]).map(def => [def.key, values[def.key]]))
      const temporary = path.join(root, '.properties-' + randomUUID() + '.tmp')
      const data = JSON.stringify(overrides)
      if (Buffer.byteLength(data) > 1024 * 1024) throw Error('当前壁纸的参数超过可保存的大小。')
      try {
        await fs.writeFile(temporary, data, {flag:'wx', mode:0o600})
        try {
          if (apply) await apply(select(values))
          await fs.rename(temporary, file)
        }
        catch (error) {
          // An interrupted command may have applied some values before failing.
          if (apply) {
            try { await apply(select(before)) }
            catch (rollbackError) {
              throw new Error(error.message + '；恢复原参数时出错：' + rollbackError.message, {cause:error})
            }
          }
          throw error
        }
      } finally { await fs.unlink(temporary).catch(() => {}) }
      return {...snapshot, values}
    }) },
    reset() { return serialize(async () => {
      const item = await selection()
      if (item) {
        await fs.unlink(selected)
        await retire(item)
      }
      return null
    }) },
    async resolveAsset(requestUrl) {
      try {
        const url = new URL(String(requestUrl))
        if (url.protocol !== 'cetvia-wallpaper:' || !idPattern.test(url.hostname) || url.port || url.username || url.password) return null
        const current = await selection()
        if (!current || current.id !== url.hostname) return null
        const raw = url.pathname.slice(1)
        if (/%2f|%5c/i.test(raw)) return null
        const entry = relativeParts(decodeURIComponent(raw)).join('/')
        if (current.kind !== 'web' && entry !== current.entry) return null
        const mime = webAssets[extension(entry)]
        if (!mime) return null
        const folder = path.join(root, current.id)
        await statOwned(folder, true)
        const file = path.join(folder, ...relativeParts(entry))
        const st = await statOwned(file)
        return {path:file, mime, size:st.size}
      } catch { return null }
    },
  }
}

module.exports = { createWallpaperStore }
