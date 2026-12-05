/**
 * 打包「源码包」用于把工程拷到 Mac 上编译。
 *
 *   npm run pack:src
 *
 * 排除平台相关产物（Windows 的 node_modules / Rust target / 安装包），
 * 只保留源码、图标、锁文件与文档，压缩后通常几 MB，AirDrop / 微信传都方便。
 */
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import JSZip from 'jszip'

const root = resolve('.')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** 目录名匹配即整棵跳过 */
const SKIP_DIRS = new Set([
  'node_modules',
  'target',
  'dist',
  '.vite',
  '.tmp-check',
  'release',
  '.git',
  '.screenshots',
  '.trae',
  '.trae-html-share-packages',
  'CuoTiData',
  '.idea',
  '.vscode'
])

/** 单文件跳过 */
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'devcheck.json'])
const SKIP_EXT = ['.log', '.tsbuildinfo']

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue
      walk(full, out)
      continue
    }
    if (SKIP_FILES.has(name)) continue
    if (SKIP_EXT.some((ext) => name.endsWith(ext))) continue
    out.push(full)
  }
  return out
}

const files = walk(root)
const zip = new JSZip()
let total = 0
for (const file of files) {
  const buffer = readFileSync(file)
  total += buffer.length
  zip.file(relative(root, file).split('\\').join('/'), buffer)
}

mkdirSync(join(root, 'release'), { recursive: true })
const outFile = join(root, 'release', `cuoti_${pkg.version}_source.zip`)
const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } })
writeFileSync(outFile, buffer)

console.log(`源码包：release/cuoti_${pkg.version}_source.zip`)
console.log(`文件数：${files.length}，原始 ${(total / 1048576).toFixed(1)} MB，压缩后 ${(buffer.length / 1048576).toFixed(1)} MB`)
