// 版本号单一来源：直接读取仓库根 package.json，避免各模块硬编码漂移。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json')

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'))
    if (typeof pkg?.version === 'string' && pkg.version.trim()) return pkg.version.trim()
  } catch { /* 回退 */ }
  return '0.0.0'
}

export const VERSION = readVersion()
