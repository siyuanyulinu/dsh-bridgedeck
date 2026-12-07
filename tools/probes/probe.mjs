// bd-r08 API 验证探针：只读，不修改任何东西。
// 运行：ELECTRON_RUN_AS_NODE=1 <DSH_NODE_EXECUTABLE> probe.mjs
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const INSTALL = process.env.DSH_INSTALL_DIR
const out = []
const log = (...a) => out.push(a.join(' '))

function pkgDir(name) {
  try { return path.dirname(require.resolve(name + '/package.json', { paths: [INSTALL] })) }
  catch (e) { return null }
}
function walk(dir, filter, max = 300, acc = [], depth = 0) {
  if (depth > 4 || acc.length >= max) return acc
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return acc }
  for (const e of ents) {
    if (acc.length >= max) break
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, filter, max, acc, depth + 1)
    else if (filter(e.name)) acc.push(p)
  }
  return acc
}
function grep(file, re, after = 2, maxHits = 8) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return 0 }
  const lines = text.split(/\r?\n/)
  let hits = 0
  for (let i = 0; i < lines.length && hits < maxHits; i++) {
    if (!re.test(lines[i])) continue
    hits++
    log(`  ${path.basename(file)}:${i + 1}`)
    for (let k = i; k <= Math.min(i + after, lines.length - 1); k++) {
      log('    ' + lines[k].slice(0, 220).replace(/\s+$/, ''))
    }
    i += after
  }
  return hits
}
function section(t) { log(''); log('===== ' + t + ' =====') }

log('node ' + process.versions.node + ' electron ' + (process.versions.electron || 'none'))
log('INSTALL ' + INSTALL)

// ---------- A. dsh-agent: create 签名与 cwd ----------
section('A @deepseek-ai/dsh-agent')
{
  const d = pkgDir('@deepseek-ai/dsh-agent')
  log('dir ' + d)
  if (d) {
    const files = walk(d, (n) => n.endsWith('.d.ts') || n.endsWith('.js'))
    log('files ' + files.map((f) => path.relative(d, f)).join(' '))
    for (const f of files.filter((x) => x.endsWith('.d.ts'))) {
      grep(f, /interface CreateAgentOptions|interface CreateAgentOptions|CreateAgentOptions\s*=/, 26, 2)
      grep(f, /\bcreate\s*\(|create\s*<|create\(options/, 1, 4)
    }
  }
}

// ---------- B. dsh-session: cwd 与删除能力 ----------
section('B @deepseek-ai/dsh-session')
{
  const d = pkgDir('@deepseek-ai/dsh-session')
  log('dir ' + d)
  if (d) {
    const files = walk(d, (n) => n.endsWith('.d.ts'))
    for (const f of files) {
      grep(f, /cwd\??:/, 0, 4)
      grep(f, /^\s+(remove|delete|dispose|archive)\w*\s*\(|class SessionStore|interface SessionStore/, 1, 4)
    }
  }
}

// ---------- C. api-session-controller: create 入参 ----------
section('C @deepseek-ai/dsh-api-session-controller')
{
  const d = pkgDir('@deepseek-ai/dsh-api-session-controller')
  log('dir ' + d)
  if (d) {
    const files = walk(d, (n) => n.endsWith('.d.ts'))
    log('dts ' + files.map((f) => path.relative(d, f)).join(' '))
    for (const f of files) grep(f, /create\s*\(|CreateSession|directory|workspaceId/, 2, 6)
  }
}

// ---------- D. client-modules: 槽位注册 API ----------
section('D @deepseek-ai/dsh-client-modules')
{
  const d = pkgDir('@deepseek-ai/dsh-client-modules')
  log('dir ' + d)
  if (d) {
    const files = walk(d, (n) => n.endsWith('.d.ts') || n.endsWith('.js'))
    for (const f of files) {
      grep(f, /register\s*\(|registerSlot|SlotOptions|keyed|inject\s*\(/, 3, 6)
    }
  }
}

// ---------- E. 谁往 main 槽位注册 ----------
section('E who registers into "main"')
{
  const base = path.join(INSTALL, 'node_modules', '@deepseek-ai')
  let dirs = []
  try { dirs = fs.readdirSync(base).filter((n) => n.startsWith('dsh-client-ui-')) } catch {}
  let shown = 0
  for (const n of dirs) {
    const files = walk(path.join(base, n), (x) => x.endsWith('.js') || x.endsWith('.tsx'))
    for (const f of files) {
      const hits = grep(f, /name:\s*['"]main['"]/, 2, 1)
      if (hits) { log('  ^ in ' + n); if (++shown >= 4) break }
    }
    if (shown >= 4) break
  }
}

// ---------- F. SQLite FTS5 ----------
section('F node:sqlite + FTS5')
try {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE t(a TEXT)')
  db.prepare('INSERT INTO t VALUES (?)').run('hello world')
  log('plain ok rows=' + JSON.stringify(db.prepare('SELECT count(*) AS c FROM t').get()))
  try {
    db.exec("CREATE VIRTUAL TABLE fts USING fts5(body, tokenize='unicode61')")
    db.prepare('INSERT INTO fts(body) VALUES (?)').run('派单 回归 门禁')
    log('FTS5 ok match=' + JSON.stringify(db.prepare("SELECT body FROM fts WHERE fts MATCH '门禁'").get()))
  } catch (e) { log('FTS5 FAIL ' + e.message) }
} catch (e) { log('node:sqlite FAIL ' + e.message) }

// ---------- G. MCP SDK ----------
section('G @modelcontextprotocol/sdk')
try {
  const pj = require.resolve('@modelcontextprotocol/sdk/package.json', { paths: [INSTALL, process.env.DSH_PROFILE_DIR] })
  log('resolved ' + pj)
  log('version ' + JSON.parse(fs.readFileSync(pj, 'utf8')).version)
  const serverMod = require.resolve('@modelcontextprotocol/sdk/server/mcp.js', { paths: [INSTALL, process.env.DSH_PROFILE_DIR] })
  const httpMod = require.resolve('@modelcontextprotocol/sdk/server/streamableHttp.js', { paths: [INSTALL, process.env.DSH_PROFILE_DIR] })
  log('mcp.js ' + serverMod)
  log('streamableHttp.js ' + httpMod)
  const { McpServer } = require(serverMod)
  const s = new McpServer({ name: 'probe', version: '0.0.0' })
  log('McpServer instantiated: ' + (s ? 'ok' : 'null'))
  log('has registerTool: ' + (typeof (s.registerTool || s.tool) === 'function'))
} catch (e) { log('MCP SDK FAIL ' + e.message) }

console.log(out.join('\n'))
