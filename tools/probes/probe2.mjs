// bd-r08 探针 2：包内只有构建后的 .js，按源码搜真实签名。
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const INSTALL = process.env.DSH_INSTALL_DIR
const A = path.dirname(INSTALL) // .../node_modules/@deepseek-ai
const out = []
const log = (...a) => out.push(a.join(' '))
const section = (t) => { log(''); log('===== ' + t + ' =====') }

function filesOf(pkg, max = 60) {
  const dir = path.join(A, pkg)
  const acc = []
  const walk = (d, depth) => {
    if (depth > 3 || acc.length >= max) return
    let ents = []
    try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      if (acc.length >= max) break
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (/\.(js|mjs|cjs)$/.test(e.name)) {
        let sz = 0
        try { sz = fs.statSync(p).size } catch {}
        if (sz < 3_500_000) acc.push(p)
      }
    }
  }
  walk(dir, 0)
  return acc
}
function grepPkg(pkg, re, opts = {}) {
  const { after = 4, maxHits = 4, maxLine = 240 } = opts
  for (const f of filesOf(pkg)) {
    let text
    try { text = fs.readFileSync(f, 'utf8') } catch { continue }
    const lines = text.split(/\r?\n/)
    let hits = 0
    for (let i = 0; i < lines.length && hits < maxHits; i++) {
      if (!re.test(lines[i])) continue
      hits++
      log(`  ${pkg}/${path.relative(path.join(A, pkg), f)}:${i + 1}`)
      for (let k = i; k <= Math.min(i + after, lines.length - 1); k++) log('    ' + lines[k].slice(0, maxLine).replace(/\s+$/, ''))
      i += after
    }
    if (hits) return hits
  }
  return 0
}

section('A1 dsh-agent: CreateAgentOptions')
grepPkg('dsh-agent', /CreateAgentOptions/, { after: 30, maxHits: 2 })
section('A2 dsh-agent: create( 与 session meta')
grepPkg('dsh-agent', /async create\(|\bcreate\(\{|\bcreate\(options/, { after: 24, maxHits: 2 })
section('A3 dsh-agent: cwd')
grepPkg('dsh-agent', /\bcwd\b/, { after: 2, maxHits: 6 })

section('B1 dsh-session: cwd in header')
grepPkg('dsh-session', /cwd/, { after: 2, maxHits: 6 })
section('B2 dsh-session: SessionStore 删除/移除')
grepPkg('dsh-session', /^\s+(remove|delete|dispose)\(|\bremove\(sessionId/, { after: 8, maxHits: 4 })

section('C dsh-api-session-controller: create 入参')
grepPkg('dsh-api-session-controller', /async create\(|create:\s*\{|directory:/, { after: 14, maxHits: 3 })

section('D dsh-client-modules: slots 服务')
grepPkg('dsh-client-modules', /class Slots|name:\s*["'`]slots["'`]|register\(slot/, { after: 10, maxHits: 3 })

section('E slots 服务实现位置（全客户端包搜索）')
{
  const pkgs = fs.readdirSync(A).filter((n) => /^dsh-(client|web)-/.test(n))
  let found = 0
  for (const p of pkgs) {
    const f = filesOf(p).find((x) => x.endsWith('.js'))
    if (!f) continue
    let t = ''
    try { t = fs.readFileSync(f, 'utf8') } catch { continue }
    if (/slots\.register|slots\.inject/.test(t)) { log('  hit ' + p); if (++found >= 6) break }
  }
}

section('F plugin-manager 的 main 面板')
grepPkg('dsh-client-ui-plugin-manager', /main|panel/i, { after: 3, maxHits: 2 })

console.log(out.join('\n'))
