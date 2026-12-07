// 开源发布前自查：本机路径 / 密钥 / 临时垃圾 / 清单一致性。
//
//   node scripts/check-release.mjs        # 退出码 0 = 可以发布，1 = 有必须修的问题
//
// 只扫仓库内受版本控制的文本文件（跳过 .git / node_modules / 二进制）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..')

const SKIP_DIRS = new Set(['.git', 'node_modules', '.rollback-dsh-bridgedeck', 'demo-data', '.venv'])
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.zip', '.gz', '.pdf', '.db', '.woff', '.woff2', '.ttf'])

/** 内容规则：命中即报错（除非整行命中白名单）。 */
const CONTENT_RULES = [
  // 盘符 + 反斜杠，且前面不是字母数字（排除 http://、dsh-app://、link:D:/ 之类）
  { id: 'win-abs-path', re: /(?<![A-Za-z0-9])[A-Za-z]:\\[^\s'"`<>|]*/, message: '本机绝对路径' },
  { id: 'posix-home', re: /\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+/, message: '本机 home 路径' },
  { id: 'win-users-path', re: /[A-Za-z]:\\Users\\[^\\\s'"`<>|]+/, message: '本机 Windows Users 路径' },
  { id: 'openai-key', re: /sk-[A-Za-z0-9_-]{20,}/, message: '疑似 API key' },
  { id: 'github-token', re: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/, message: '疑似 GitHub token' },
  { id: 'aws-key', re: /AKIA[0-9A-Z]{16}/, message: '疑似 AWS key' },
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, message: '私钥' },
  { id: 'long-hex-token', re: /Bearer\s+[A-Fa-f0-9]{32,}/, message: '疑似真实 Bearer token' },
]

/** 本文件本身就是规则定义，里面必然出现这些模式，跳过。 */
const CONTENT_SKIP = new Set(['scripts/check-release.mjs'])

/** 合成样例里允许出现形如绝对路径的占位值（都是文档里的示例目录）。 */
const LINE_WHITELIST = [
  /D:\\work\\(proj-a|dsh-bridgedeck|bd-data)/,
  /D:\\tmp\\bd-demo/,
  /C:\\data\\dsh-bridgedeck/,
  /D:\\data\\/,
  /<DSH_INSTALL_DIR>/,
]

/** 文件名规则：命中即报错。 */
const JUNK_FILE = [
  { re: /\.(log|tmp|bak|tsbuildinfo|orig|rej)$/i, message: '临时/备份文件' },
  { re: /^\.DS_Store$|^Thumbs\.db$|^desktop\.ini$/i, message: '系统垃圾文件' },
  { re: /^\.env(\.|$)/i, message: '环境变量文件（可能含密钥）' },
  { re: /^\.out-/, message: '本地调试输出' },
  { re: /\.db(-wal|-shm)?$/i, message: '本地数据库' },
]

const errors = []
const warnings = []

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(path.join(dir, entry.name), out)
    } else {
      out.push(path.join(dir, entry.name))
    }
  }
  return out
}

const files = walk(repo)
const rel = (file) => path.relative(repo, file).split(path.sep).join('/')

// ---------------------------------------------------------------- 1. 垃圾文件
for (const file of files) {
  const name = path.basename(file)
  for (const rule of JUNK_FILE) {
    if (rule.re.test(name)) errors.push(`[${rule.message}] ${rel(file)}`)
  }
}

// ------------------------------------------------------------ 2. 内容规则
const textFiles = files.filter((file) => !BINARY_EXT.has(path.extname(file).toLowerCase()))
for (const file of textFiles) {
  if (CONTENT_SKIP.has(rel(file))) continue
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    warnings.push(`[无法按 UTF-8 读取] ${rel(file)}`)
    continue
  }
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!line.trim()) continue
    // JS 源码里的转义写法（D:\\work\\x）折叠成单反斜杠后再过白名单，
    // 这样"示例路径"与"真路径"用同一套规则判断。
    const probe = line.replace(/\\\\/g, '\\')
    if (LINE_WHITELIST.some((re) => re.test(probe))) continue
    for (const rule of CONTENT_RULES) {
      if (!rule.re.test(line)) continue
      errors.push(`[${rule.message}] ${rel(file)}:${index + 1}  ${line.trim().slice(0, 110)}`)
    }
  }
}

// --------------------------------------------------------- 3. 清单一致性
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const pkg = readJson(path.join(repo, 'package.json'))
const checks = [
  ['package.json name', pkg.name === 'dsh-bridgedeck', `实际 ${pkg.name}`],
  ['package.json license', pkg.license === 'MIT', `实际 ${pkg.license}`],
  ['package.json type', pkg.type === 'module', `实际 ${pkg.type}`],
  ['package.json dsh.bundle.patch', pkg.dsh?.bundle?.patch === './cordis.patch.yml', JSON.stringify(pkg.dsh?.bundle)],
  ['package.json client 导出', pkg.exports?.['./client'] === './src/client.js', JSON.stringify(pkg.exports?.['./client'])],
  ['files 覆盖 scripts', Array.isArray(pkg.files) && pkg.files.includes('scripts'), 'files 缺少 scripts'],
  ['files 覆盖 tools', Array.isArray(pkg.files) && pkg.files.includes('tools'), 'files 缺少 tools'],
  ['files 覆盖 src', Array.isArray(pkg.files) && pkg.files.includes('src'), 'files 缺少 src'],
  ['MCP SDK 依赖', Boolean(pkg.dependencies?.['@modelcontextprotocol/sdk']), '缺少依赖声明'],
]
for (const [label, passed, detail] of checks) {
  if (!passed) errors.push(`[清单] ${label} 不满足：${detail}`)
}

const license = fs.readFileSync(path.join(repo, 'LICENSE'), 'utf8')
if (!/^MIT License/m.test(license)) errors.push('[清单] LICENSE 不是 MIT 文本')

const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8')
const TEN_TOOLS = [
  'bridgedeck_dispatch', 'bridgedeck_status', 'bridgedeck_stream', 'bridgedeck_wait_result', 'bridgedeck_cancel',
  'bridgedeck_search', 'bridgedeck_diff', 'bridgedeck_series', 'bridgedeck_check_rules', 'bridgedeck_lineage',
]
for (const tool of TEN_TOOLS) {
  if (!readme.includes(tool)) errors.push(`[文档] README 没有提到工具 ${tool}`)
}
if (!readme.includes('install-local') || !readme.includes('rollback-local')) {
  errors.push('[文档] README 没有交代安装/回滚脚本')
}

const skill = fs.readFileSync(path.join(repo, 'skills', 'dsh-bridgedeck', 'SKILL.md'), 'utf8')
if (!/^---[\s\S]*?name:\s*dsh-bridgedeck[\s\S]*?description:/.test(skill)) {
  errors.push('[文档] SKILL.md 缺少 name/description front-matter')
}
for (const tool of TEN_TOOLS) {
  if (!skill.includes(tool)) errors.push(`[文档] SKILL.md 没有提到工具 ${tool}`)
}

for (const required of ['src/index.js', 'src/client.js', 'cordis.patch.yml', 'icon.svg', 'locale/zh.json', 'docs/API-FINDINGS.md', 'docs/P3-ACCEPTANCE.md', 'scripts/install-local.ps1', 'scripts/rollback-local.ps1']) {
  if (!fs.existsSync(path.join(repo, required))) errors.push(`[文件] 缺少 ${required}`)
}

// ------------------------------------------------------------------ 4. 输出
console.log(`扫描 ${files.length} 个文件（${textFiles.length} 个按文本检查）`)
if (errors.length) {
  console.log('')
  console.log(`发现 ${errors.length} 个必须修的问题：`)
  for (const item of errors) console.log('  ERR  ' + item)
}
if (warnings.length) {
  console.log('')
  console.log(`提示 ${warnings.length} 条：`)
  for (const item of warnings) console.log('  WARN ' + item)
}
if (!errors.length) {
  console.log('')
  console.log('检查通过：无本机路径、无密钥、无临时垃圾，清单与文档一致。')
}

process.exit(errors.length ? 1 : 0)
