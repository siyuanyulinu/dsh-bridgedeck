// bd-r08 探针 4：keyed 槽位（main）的注册形状 + 面板选择 + 归档/删除能力
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const INSTALL = process.env.DSH_INSTALL_DIR
const A = path.dirname(INSTALL)
const out = []
const log = (...a) => out.push(a.join(' '))
const section = (t) => { log(''); log('===== ' + t + ' =====') }

function read(p) { try { return fs.readFileSync(p, 'utf8') } catch { return null } }
function around(text, needle, before = 260, after = 420, max = 3) {
  let i = -1, n = 0
  while (n < max && (i = text.indexOf(needle, i + 1)) >= 0) {
    n++
    log(`  @${i} ... ${text.slice(Math.max(0, i - before), i + after).replace(/\n/g, '⏎')}`)
    log('')
  }
  if (!n) log('  (no ' + needle + ')')
}

section('A main 槽位注册形状（ui-conversation / plugin-manager）')
for (const pkg of ['dsh-client-ui-conversation', 'dsh-client-ui-plugin-manager', 'dsh-client-ui-layout']) {
  const p = path.join(A, pkg, 'lib', 'client.js')
  const t = read(p)
  log('-- ' + pkg + ' size=' + (t ? t.length : 'MISSING'))
  if (!t) continue
  around(t, 'name:`main`', 300, 500, 2)
  around(t, 'name:"main"', 300, 500, 1)
  around(t, "name:'main'", 300, 500, 1)
}

section('B keyed 选项名：slots.register({ ... key:')
{
  const p = path.join(A, 'dsh-client-ui-sidebar-right', 'lib', 'client.js')
  const t = read(p)
  log('-- sidebar-right size=' + (t ? t.length : 'MISSING'))
  if (t) {
    around(t, 'name:`rightbar`', 250, 400, 1)
    around(t, 'name:`sidebar.right.pane.tab`', 250, 400, 1)
  }
}

section('C selectPanel 的真实用法')
{
  for (const pkg of ['dsh-client-ui-plugin-manager', 'dsh-client-ui-layout']) {
    const t = read(path.join(A, pkg, 'lib', 'client.js'))
    log('-- ' + pkg)
    if (t) around(t, 'selectPanel(', 200, 260, 3)
  }
}

section('D workspaceRegistry 的归档/移除能力')
{
  const p = path.join(A, 'dsh-workspace', 'lib', 'index.js')
  const t = read(p)
  log('-- dsh-workspace size=' + (t ? t.length : 'MISSING'))
  if (t) for (const n of ['async archiveSession(', 'async deleteSession(', 'async removeSession(', 'async create(', 'unarchiveSession(']) {
    const i = t.indexOf(n)
    log('  ' + n + ' → ' + (i >= 0 ? 'FOUND @' + i : 'absent'))
    if (i >= 0) log('    ' + t.slice(i, i + 300).replace(/\n/g, '⏎'))
  }
}

section('E 会话是否有删除 API（sessionController / persistence）')
{
  for (const pkg of ['dsh-api-session-controller', 'dsh-session-persistence', 'dsh-session-log-deepseek']) {
    const t = read(path.join(A, pkg, 'lib', 'index.js')) || read(path.join(A, pkg, 'lib', 'client.js'))
    log('-- ' + pkg + ' size=' + (t ? t.length : 'MISSING'))
    if (!t) continue
    for (const n of ['deleteSession', 'removeSession', 'delete(', 'remove(']) {
      const i = t.indexOf(n)
      if (i >= 0) { log('  ' + n + ' @' + i + ' ' + t.slice(i - 60, i + 140).replace(/\n/g, '⏎')); break }
    }
  }
}

section('F Config 声明方式（已装插件实样）')
{
  // 不给死路径：从 profile 目录推，缺就跳过
  const profile = process.env.DSH_PROFILE_DIR || ''
  const p = profile ? path.join(profile, 'node_modules', 'dsh-as-mcp-server', 'cordis.patch.yml') : ''
  const t = p ? read(p) : null
  log(t ? t : `MISSING (set DSH_PROFILE_DIR; tried ${p || '<unset>'})`)
}

console.log(out.join('\n'))
