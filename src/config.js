// 配置解析：全部默认值 + 校验 + 数据目录/沙箱目录/密钥的落位规则。
// 设计约束（来自 bd-r08 §7-5）：
//   - 目录可自定义，绝不写死 ~/.dsh-bridgedeck/
//   - 未指定时默认放在「当前会话工作区的上一级目录」下的 dsh-bridgedeck/
//   - 上一级不存在或不可写 → 回退 ~/.dsh-bridgedeck/
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { clampInt, normalizeAbsPath } from './util.js'
import { parseModelRef } from './engine/models.js'

/** 配置里的 defaultModel：空串合法（= 继承 DSH 默认），非空必须是 provider/model。 */
function normalizeModelRef(value) {
  if (value === undefined || value === null) return ''
  const raw = String(value).trim()
  if (!raw) return ''
  const parsed = parseModelRef(raw)
  if (!parsed) throw new ConfigError(`defaultModel 必须是 provider/model 形式（或留空继承 DSH 默认），收到 "${raw}"`)
  return `${parsed.provider}/${parsed.model}`
}

export const DEFAULT_CONFIG = Object.freeze({
  host: '127.0.0.1',
  port: 51688,
  token: '',
  dataDir: '',
  sandboxDir: '',
  targetCwdAllowlist: [],
  maxConcurrent: 2,
  taskTimeoutMs: 30 * 60 * 1000,
  workspaceTitle: 'BridgeDeck',
  defaultModel: '',
})

/** 已知会与官方/同生态 DSH 插件直接冲突的保留端口。配成这些值直接拒绝启动。 */
export const RESERVED_PORTS = Object.freeze({
  51630: 'dsh-as-mcp-server 默认端口',
  51631: 'dsh-as-mcp-server 旧文档端口',
})

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])

function asStringList(value) {
  if (value === undefined || value === null) return []
  const arr = Array.isArray(value) ? value : [value]
  return arr.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
}

/** 默认可写判定：目录存在且能写能进。测试可注入。 */
export function defaultIsWritable(dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return false
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 数据目录落位（唯一的目录推断规则，测试与 README 都以此为准）：
 *   1. 显式 dataDir 优先；
 *   2. 否则取「工作区上一级」下的 dsh-bridgedeck/（不进入工作区，不污染仓库 git）；
 *   3. 上一级不存在/不可写 → ~/.dsh-bridgedeck/。
 */
export function resolveDataDir({ dataDir, cwd, homeDir, isWritable = defaultIsWritable } = {}) {
  const explicit = normalizeAbsPath(dataDir)
  if (explicit) return explicit
  const base = path.resolve(cwd || process.cwd())
  const parent = path.dirname(base)
  if (parent && parent !== base && isWritable(parent)) {
    return path.join(parent, 'dsh-bridgedeck')
  }
  return path.join(homeDir || os.homedir(), '.dsh-bridgedeck')
}

/**
 * @param {object} raw  插件 config（cordis.patch.yml 里的那一段）
 * @param {{cwd?:string, homeDir?:string, isWritable?:Function}} ctxEnv 注入环境，便于测试
 */
export function resolveConfig(raw = {}, ctxEnv = {}) {
  const merged = { ...DEFAULT_CONFIG, ...(raw || {}) }
  const problems = []

  const host = String(merged.host || '').trim()
  if (!LOOPBACK.has(host)) {
    throw new ConfigError(`host 只允许回环地址（127.0.0.1 / localhost / ::1），收到 "${host}"。本插件默认只对本机暴露。`)
  }

  const portRaw = Number(merged.port ?? DEFAULT_CONFIG.port)
  // 0 = 让系统分配临时端口（仅测试/排障用）；其余走范围校验
  const port = portRaw === 0 ? 0 : clampInt(merged.port, 1, 65535, DEFAULT_CONFIG.port)
  if (port !== 0 && RESERVED_PORTS[port]) {
    throw new ConfigError(`端口 ${port} 属于保留端口（${RESERVED_PORTS[port]}），请换一个（默认 ${DEFAULT_CONFIG.port}）。`)
  }

  const dataDir = resolveDataDir({
    dataDir: merged.dataDir,
    cwd: ctxEnv.cwd,
    homeDir: ctxEnv.homeDir,
    isWritable: ctxEnv.isWritable,
  })

  // 沙箱目录：派单默认在这里干活，必须落在 dataDir 之内
  let sandboxDir = normalizeAbsPath(merged.sandboxDir)
  if (sandboxDir) {
    const rel = path.relative(dataDir, sandboxDir)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      problems.push(`sandboxDir 必须位于 dataDir 之内：${sandboxDir}`)
    }
  } else {
    sandboxDir = path.join(dataDir, 'sandbox')
  }

  const allow = []
  for (const item of asStringList(merged.targetCwdAllowlist)) {
    const abs = normalizeAbsPath(item)
    if (!abs) { problems.push(`targetCwdAllowlist 里有非绝对路径：${item}（已忽略）`); continue }
    if (!allow.includes(abs)) allow.push(abs)
  }

  const token = typeof merged.token === 'string' ? merged.token.trim() : ''
  if (token && token.length < 16) {
    problems.push('token 至少 16 个字符（safeEqual 之外的暴力尝试成本太低的配置不放过）')
  }

  const cfg = {
    host,
    port,
    token,
    dataDir,
    sandboxDir,
    targetCwdAllowlist: allow,
    maxConcurrent: clampInt(merged.maxConcurrent, 1, 8, DEFAULT_CONFIG.maxConcurrent),
    taskTimeoutMs: clampInt(merged.taskTimeoutMs, 5_000, 2 * 60 * 60 * 1000, DEFAULT_CONFIG.taskTimeoutMs),
    workspaceTitle: typeof merged.workspaceTitle === 'string' && merged.workspaceTitle.trim()
      ? merged.workspaceTitle.trim()
      : DEFAULT_CONFIG.workspaceTitle,
    // 空 = 继承 DSH 部署默认模型；非空必须是 provider/model
    defaultModel: normalizeModelRef(merged.defaultModel),
  }
  if (problems.length) throw new ConfigError(problems.join('；'))
  return cfg
}

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BridgeDeckConfigError'
    this.code = 'BRIDGEDECK_CONFIG'
  }
}

/** 建目录 + 确保 token 存在（首次启动生成并落盘 <dataDir>/token，权限 600）。 */
export function ensureRuntimeDirs(cfg) {
  fs.mkdirSync(cfg.dataDir, { recursive: true })
  fs.mkdirSync(cfg.sandboxDir, { recursive: true })
  const tokenFile = path.join(cfg.dataDir, 'token')
  if (cfg.token) {
    return { ...cfg, tokenFile, tokenGenerated: false }
  }
  let token = ''
  try {
    token = fs.readFileSync(tokenFile, 'utf8').trim()
  } catch { /* 首次运行 */ }
  let tokenGenerated = false
  if (token.length < 16) {
    token = crypto.randomBytes(24).toString('hex')
    tokenGenerated = true
    fs.writeFileSync(tokenFile, token + '\n', { encoding: 'utf8', mode: 0o600 })
  }
  return { ...cfg, token, tokenFile, tokenGenerated }
}

export { LOOPBACK }

/** 读取落盘的设置（<dataDir>/settings.json，其次 ~/.dsh-bridgedeck/settings.json）。 */
export function loadSettings(cfg) {
  const candidates = [
    path.join(cfg.dataDir, 'settings.json'),
    path.join(os.homedir(), '.dsh-bridgedeck', 'settings.json'),
  ]
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object') return { file, ...parsed }
    } catch { /* 没有设置文件 */ }
  }
  return null
}

/**
 * 配置解析的完整入口：yml 配置 → 落盘设置覆盖 → 目录创建 → token。
 * 设置里的 dataDir 会改变后续解析，所以是两趟解析（先定位 settings，再按 settings 重解一次）。
 */
export function resolveRuntimeConfig(raw = {}, ctxEnv = {}) {
  let cfg = resolveConfig(raw, ctxEnv)
  const settings = loadSettings(cfg)
  if (settings?.dataDir && String(settings.dataDir).trim() !== cfg.dataDir) {
    try {
      cfg = resolveConfig({ ...raw, dataDir: String(settings.dataDir).trim() }, ctxEnv)
    } catch { /* 设置里的目录非法就忽略，回退 yml */ }
  }
  if (typeof settings?.defaultModel === 'string') {
    try {
      cfg = { ...cfg, defaultModel: normalizeModelRef(settings.defaultModel) }
    } catch { /* 设置里的模型写法非法就忽略，回退 yml */ }
  }
  if (Array.isArray(settings?.targetCwdAllowlist)) {
    const allow = []
    for (const item of settings.targetCwdAllowlist) {
      const abs = normalizeAbsPath(item)
      if (abs && !allow.includes(abs)) allow.push(abs)
    }
    cfg = { ...cfg, targetCwdAllowlist: allow }
  }
  return ensureRuntimeDirs(cfg)
}

/** 尽量解析符号链接/junction 的真实路径；目录尚未创建或解析失败时回退到字面绝对路径。 */
export function tryRealpath(target) {
  try {
    return fs.realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

/** child 是否在 base 之内（含 base 自身）。 */
export function isInsidePath(base, child) {
  const rel = path.relative(base, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * target_cwd 的唯一校验入口：
 *   不传 → 受管沙箱目录；传了 → 必须在沙箱内或配置白名单内，且目录真实存在。
 * 校验时会同时按真实路径（realpathSync）判定，防止 junction/symlink 绕过白名单，
 * 也兼容把外部工程 junction 到白名单目录内的用法。
 * 白名单为空时**不允许**在沙箱之外执行（安全默认）。
 */
export function createCwdResolver(cfg) {
  return function resolveTargetCwd(requested) {
    if (requested === undefined || requested === null || String(requested).trim() === '') {
      return { cwd: cfg.sandboxDir }
    }
    const abs = normalizeAbsPath(requested)
    if (!abs) {
      return { error: `target_cwd 必须是绝对路径：${requested}`, code: 'BRIDGEDECK_CWD_INVALID' }
    }
    const realAbs = tryRealpath(abs)
    const realSandbox = tryRealpath(cfg.sandboxDir)
    const inSandbox = isInsidePath(realSandbox, realAbs)
    const inAllowlist = cfg.targetCwdAllowlist.some((base) => isInsidePath(tryRealpath(base), realAbs))
    if (!inSandbox && !inAllowlist) {
      return {
        error: `target_cwd 不在受管沙箱或白名单内：${abs}（真实路径 ${realAbs}）。如需在外部工程目录执行，请把该目录加进配置项 targetCwdAllowlist。`,
        code: 'BRIDGEDECK_CWD_DENIED',
      }
    }
    try {
      if (!fs.statSync(realAbs).isDirectory()) {
        return { error: `target_cwd 不是目录：${abs}`, code: 'BRIDGEDECK_CWD_INVALID' }
      }
    } catch {
      return { error: `target_cwd 不存在：${abs}`, code: 'BRIDGEDECK_CWD_NOT_FOUND' }
    }
    return { cwd: realAbs }
  }
}

