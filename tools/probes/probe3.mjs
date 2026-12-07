// bd-r08 探针 3：agents.create 的 options、会话 cwd、以及全量槽位目录
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const INSTALL = process.env.DSH_INSTALL_DIR
const A = path.dirname(INSTALL)
const out = []
const log = (...a) => out.push(a.join(' '))
const section = (t) => { log(''); log('===== ' + t + ' =====') }

function readLines(p) {
  try { return fs.readFileSync(p, 'utf8').split(/\r?\n/) } catch { return null }
}
function show(p, from, to) {
  const lines = readLines(p)
  if (!lines) { log('  MISS ' + p); return }
  log(`  ${path.basename(p)}:${from}-${to}`)
  for (let i = from - 1; i < Math.min(to, lines.length); i++) {
    log(String(i + 1).padStart(5) + '  ' + lines[i].slice(0, 200).replace(/\s+$/, ''))
  }
}

section('A dsh-agent.create 的 JSDoc 与 CreateAgentOptions')
show(path.join(A, 'dsh-agent', 'lib', 'index.js'), 515, 600)

section('B dsh-agent-loop: createAgent 实现的入参')
{
  const p = path.join(A, 'dsh-agent-loop', 'lib', 'index.js')
  const lines = readLines(p) || []
  let hit = -1
  for (let i = 0; i < lines.length; i++) if (/createAgent\s*\(/.test(lines[i])) { hit = i; break }
  if (hit >= 0) show(p, hit + 1, hit + 45)
  else log('  createAgent not found; files=' + fs.readdirSync(path.join(A, 'dsh-agent-loop', 'lib')).join(','))
  // 找 meta/cwd/sessionId 用法
  for (let i = 0; i < lines.length; i++) {
    if (/\bmeta\s*[:=]|\bcwd\b/.test(lines[i])) {
      log('  ~' + (i + 1) + '  ' + lines[i].slice(0, 200).trim())
    }
    if (out.length > 260) break
  }
}

section('C SessionStore.create 的 options（meta.cwd）')
{
  const p = path.join(A, 'dsh-session', 'lib', 'index.js')
  const lines = readLines(p) || []
  let idx = -1
  for (let i = 0; i < lines.length; i++) if (/^\s+create\(sessionId/.test(lines[i]) || /^\s+create\(id,/.test(lines[i])) { idx = i; break }
  if (idx >= 0) show(p, idx - 20, idx + 25)
  else log('  store create not found')
}

section('D 槽位目录：所有 client 包里的 slots.inject/register 名称')
{
  const names = new Map()
  const pkgs = []
  try { for (const n of fs.readdirSync(A)) if (/^dsh-(client|web)-/.test(n)) pkgs.push(n) } catch {}
  for (const p of pkgs) {
    const dir = path.join(A, p)
    const walk = (d, depth) => {
      if (depth > 3) return
      let ents = []
      try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
      for (const e of ents) {
        const q = path.join(d, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(q, depth + 1); continue }
        if (!/\.(js|mjs)$/.test(e.name)) continue
        let sz = 0
        try { sz = fs.statSync(q).size } catch { continue }
        if (sz > 4_000_000) continue
        const text = fs.readFileSync(q, 'utf8')
        const re = /slots\.(?:inject|register)\(\s*[`'"]([^`'"]+)[`'"]/g
        let m
        while ((m = re.exec(text))) {
          const k = m[1]
          if (!names.has(k)) names.set(k, p)
        }
      }
    }
    walk(dir, 0)
  }
  for (const [k, p] of [...names.entries()].sort()) log('  ' + k + '   ← ' + p)
}

section('E selectPanel 的调用点（看面板 key 怎么给）')
{
  const pkgs = fs.readdirSync(A).filter((n) => /^dsh-client-ui-/.test(n))
  let shown = 0
  for (const p of pkgs) {
    const dir = path.join(A, p)
    const walk = (d, depth) => {
      if (depth > 2 || shown >= 6) return
      let ents = []
      try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
      for (const e of ents) {
        if (shown >= 6) break
        const q = path.join(d, e.name)
        if (e.isDirectory()) { walk(q, depth + 1); continue }
        if (!/\.js$/.test(e.name)) continue
        let sz = 0
        try { sz = fs.statSync(q).size } catch { continue }
        if (sz > 4_000_000) continue
        const lines = fs.readFileSync(q, 'utf8').split(/\r?\n/)
        for (let i = 0; i < lines.length && shown < 6; i++) {
          if (!/selectPanel\(|register\(\{\s*name:\s*[`'"]main/.test(lines[i])) continue
          log(`  ${p}:${i + 1}`)
          for (let k = i; k <= Math.min(i + 6, lines.length - 1); k++) log('    ' + lines[k].slice(0, 220).trim())
          shown++
        }
      }
    }
    walk(dir, 0)
  }
}

console.log(out.join('\n'))
