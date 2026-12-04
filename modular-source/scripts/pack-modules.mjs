import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import catalog from '../tools/catalog.cjs'
import lifecycle from '../tools/lifecycle.cjs'
import zip from '../tools/zipmini.cjs'

const { validId, dir, write } = catalog
const { readFolder, validatePackage, sha256, metadataFile } = lifecycle
const { makeZip } = zip
const root = fileURLToPath(new URL('../', import.meta.url))
const builtinRoot = path.join(root, 'tools', 'modules')
const output = path.join(root, 'dist', 'tools')
const usage = '用法：node scripts/pack-modules.mjs [模块ID | --dir 模块目录]'

function entries(args) {
  if (args.length === 0) {
    return fs.readdirSync(builtinRoot, { withFileTypes: true }).filter(item => item.isDirectory() && validId(item.name))
      .map(item => ({ folder: path.join(builtinRoot, item.name), expected: item.name }))
  }
  if (args.length === 1 && validId(args[0])) return [{ folder: path.join(builtinRoot, args[0]), expected: args[0] }]
  if (args.length === 2 && args[0] === '--dir') return [{ folder: path.resolve(args[1]) }]
  throw Error(usage)
}

try {
  const modules = entries(process.argv.slice(2)).map(({ folder, expected }) => {
    const files = readFolder(folder, { packing: true })
    const { manifest, hashes } = validatePackage(files)
    const { id, name, version, permissions } = manifest
    if (expected && id !== expected) throw Error('模块 ID 必须与内置模块文件夹名称一致：' + expected)
    const sorted = new Map([...files].sort(([a], [b]) => a.localeCompare(b, 'en')))
    sorted.set(metadataFile, Buffer.from(JSON.stringify(hashes, null, 2) + '\n'))
    const archive = makeZip(sorted)
    return { id, name, version, sha256: sha256(archive), size: archive.length, permissions, archive }
  })
  const destination = dir(path.join(output, 'modules'))
  const index = modules.map(({ id, archive, ...item }) => {
    const result = path.join(destination, id + '.cetmod')
    write(result, archive)
    console.log(path.relative(root, result))
    return { id, ...item }
  })
  write(path.join(output, 'index.json'), JSON.stringify({ generatedAt: new Date().toISOString(), apiVersion: 1, modules: index }, null, 2) + '\n')
} catch (error) {
  console.error(String(error.message))
  process.exitCode = 1
}
