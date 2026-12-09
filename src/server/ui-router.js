// 控制台数据接口：挂在 DSH 自己的 webServer 上（同源，无 CORS、无第二个端口）。
//
// 为什么不上 51688：桌面版页面跑在 `dsh-app://app/`，Electron 的协议处理会把非静态路径
// 转发给 Host（见 better-sidebar 的 host-route-url 注释），所以同源相对路径才是通的路；
// 51688 留给外部 MCP/HTTP 客户端，那边有独立 Bearer token。
//
// 安全：这里只做 GET 查询与 POST 规则/设置（用户主动操作）；不提供派单与取消，
// 避免页面被第三方脚本借道驱动 agent。修改敏感项（白名单 / dataDir）需携带由
// GET /bridgedeck/api/config 签发的一次性 confirmNonce，且始终采用读取旧配置深合并 + 校验预演。
import crypto from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { resolveConfig } from '../config.js'
import { normalizeDefaultModel } from '../engine/models.js'
import { VERSION } from '../version.js'

const MAX_BODY = 256 * 1024
const NONCE_TTL_MS = 5 * 60 * 1000

export function createUiRouter({ queries, runner, cfg, version = VERSION, logger = console } = {}) {
  const routes = []
  const on = (method, pattern, handler) => routes.push({ method, pattern, handler })
  const nonces = new Map()

  const issueNonce = () => {
    const now = Date.now()
    for (const [key, exp] of nonces) if (exp <= now) nonces.delete(key)
    while (nonces.size >= 32) {
      const oldest = nonces.keys().next().value
      if (!oldest) break
      nonces.delete(oldest)
    }
    const token = crypto.randomBytes(16).toString('hex')
    nonces.set(token, now + NONCE_TTL_MS)
    return token
  }

  const consumeNonce = (token) => {
    if (typeof token !== 'string' || !token.trim()) return false
    const exp = nonces.get(token)
    if (!exp) return false
    nonces.delete(token)
    return exp > Date.now()
  }

  on('GET', /^\/bridgedeck\/api\/health$/, () => ({
    ok: true, version, dataDir: cfg.dataDir, sandboxDir: cfg.sandboxDir,
    targetCwdAllowlist: cfg.targetCwdAllowlist, engines: runner?.engineInfo ?? null,
  }))
  on('GET', /^\/bridgedeck\/api\/models$/, () => queries.listModels())
  on('GET', /^\/bridgedeck\/api\/summary$/, () => queries.summary())
  on('GET', /^\/bridgedeck\/api\/projects$/, () => ({ projects: queries.projects() }))

  on('GET', /^\/bridgedeck\/api\/tasks$/, (_m, url) => ({
    tasks: queries.listTasks({
      limit: numberParam(url, 'limit', 50, 1, 500),
      status: url.searchParams.get('status') || null,
      project: url.searchParams.get('project') || null,
    }),
  }))
  on('GET', /^\/bridgedeck\/api\/task\/([^/]+)$/, (m) => {
    const task = queries.taskView(decodeURIComponent(m[1]))
    if (!task) throw notFound('任务不存在')
    return { task, events: runner ? runner.events(task.taskId, { limit: 200 }) : [] }
  })
  on('GET', /^\/bridgedeck\/api\/search$/, (_m, url) => ({
    tasks: queries.search(url.searchParams.get('q') ?? '', numberParam(url, 'limit', 20, 1, 100)),
  }))
  on('GET', /^\/bridgedeck\/api\/diff$/, (_m, url) => {
    const left = url.searchParams.get('left')
    const right = url.searchParams.get('right')
    if (!left || !right) throw badInput('需要 left 与 right 两个任务 id')
    return queries.diff(left, right)
  })
  on('GET', /^\/bridgedeck\/api\/gate$/, (_m, url) => queries.checkRules({
    project: url.searchParams.get('project') ?? '',
    limit: numberParam(url, 'limit', 20, 1, 200),
  }))
  on('GET', /^\/bridgedeck\/api\/series$/, (_m, url) => {
    const metric = url.searchParams.get('metric')
    if (!metric) throw badInput('需要 metric 参数')
    try {
      return queries.series({
        metricPath: metric,
        project: url.searchParams.get('project') ?? '',
        limit: numberParam(url, 'limit', 100, 1, 500),
      })
    } catch (error) {
      if (String(error?.code).startsWith('BRIDGEDECK_')) throw error
      throw error
    }
  })
  on('GET', /^\/bridgedeck\/api\/metrics$/, (_m, url) => ({
    metrics: queries.metricPaths({ project: url.searchParams.get('project') ?? '' }),
    overview: queries.seriesOverview({ project: url.searchParams.get('project') ?? '' }),
  }))
  on('GET', /^\/bridgedeck\/api\/lineage$/, (_m, url) => queries.lineage({
    project: url.searchParams.get('project') ?? '',
    limit: numberParam(url, 'limit', 200, 1, 500),
  }))
  on('GET', /^\/bridgedeck\/api\/rules$/, (_m, url) => ({
    rules: queries.listRules(url.searchParams.get('project') || null),
    ...queries.constants(),
  }))
  on('POST', /^\/bridgedeck\/api\/rules$/, (_m, _url, body) => ({ rule: queries.saveRule(body ?? {}) }))
  on('POST', /^\/bridgedeck\/api\/rules\/delete$/, (_m, _url, body) => {
    if (!body?.id) throw badInput('需要规则 id')
    return { deleted: queries.deleteRule(String(body.id)) }
  })
  on('GET', /^\/bridgedeck\/api\/config$/, () => ({
    dataDir: cfg.dataDir,
    sandboxDir: cfg.sandboxDir,
    targetCwdAllowlist: cfg.targetCwdAllowlist,
    defaultModel: cfg.defaultModel,
    port: cfg.port,
    host: cfg.host,
    confirmNonce: issueNonce(),
    note: '在这里改动会在下次启动插件时生效（写入 <dataDir>/settings.json）。',
  }))
  const handleConfigWrite = async (_m, _url, body) => {
    const payload = body ?? {}
    const touchesSensitive = Object.prototype.hasOwnProperty.call(payload, 'targetCwdAllowlist')
      || Object.prototype.hasOwnProperty.call(payload, 'dataDir')
    if (touchesSensitive && !consumeNonce(payload.confirmNonce)) {
      throw Object.assign(
        new Error('修改数据目录或派单白名单需要有效的确认令牌（confirmNonce），请刷新设置页后重试。'),
        { status: 403, code: 'BRIDGEDECK_CONFIRM_REQUIRED' },
      )
    }
    return saveSettings(cfg, payload)
  }
  on('POST', /^\/bridgedeck\/api\/config$/, handleConfigWrite)
  on('POST', /^\/bridgedeck\/api\/config\/sensitive$/, handleConfigWrite)

  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const method = (req.method ?? 'GET').toUpperCase()
    try {
      for (const route of routes) {
        if (route.method !== method) continue
        const match = route.pattern.exec(url.pathname)
        if (!match) continue
        const body = method === 'POST' ? await readJson(req) : null
        const payload = await route.handler(match, url, body)
        return sendJson(res, 200, payload)
      }
      return sendJson(res, 404, { error: { code: 'BRIDGEDECK_NOT_FOUND', message: `未知接口 ${method} ${url.pathname}` } })
    } catch (error) {
      const status = error?.status ?? 500
      if (status >= 500) logger.warn?.(`[dsh-bridgedeck] UI 接口失败 ${method} ${url.pathname}: ${error?.stack ?? error}`)
      return sendJson(res, status, { error: { code: error?.code ?? 'BRIDGEDECK_INTERNAL', message: String(error?.message ?? error) } })
    }
  }
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw Object.assign(new Error('请求体过大'), { status: 413, code: 'BRIDGEDECK_BODY_TOO_LARGE' })
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { status: 400, code: 'BRIDGEDECK_BAD_JSON' })
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function numberParam(url, name, fallback, min, max) {
  const rawText = url.searchParams.get(name)
  if (rawText === null || rawText.trim() === '') return fallback
  const raw = Number(rawText)
  if (!Number.isFinite(raw)) return fallback
  return Math.min(Math.max(Math.trunc(raw), min), max)
}

function notFound(message) {
  return Object.assign(new Error(message), { status: 404, code: 'BRIDGEDECK_NOT_FOUND' })
}

function badInput(message) {
  return Object.assign(new Error(message), { status: 400, code: 'BRIDGEDECK_BAD_INPUT' })
}

/** 设置落盘：读取旧 settings.json 深合并 → resolveConfig 预演校验 → 写回；不会误清未传入字段。 */
export async function saveSettings(cfg, body = {}) {
  const settingsFile = path.join(cfg.dataDir, 'settings.json')
  let existing = {}
  try {
    const raw = JSON.parse(await fsp.readFile(settingsFile, 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) existing = raw
  } catch { /* 首次写入 */ }

  const merged = {}
  if (typeof existing.dataDir === 'string' && existing.dataDir.trim()) merged.dataDir = existing.dataDir.trim()
  if (Array.isArray(existing.targetCwdAllowlist)) merged.targetCwdAllowlist = existing.targetCwdAllowlist
  if (typeof existing.defaultModel === 'string') merged.defaultModel = existing.defaultModel

  if (Object.prototype.hasOwnProperty.call(body, 'targetCwdAllowlist')) {
    if (!Array.isArray(body.targetCwdAllowlist)) {
      throw badInput('targetCwdAllowlist 必须是字符串数组')
    }
    merged.targetCwdAllowlist = body.targetCwdAllowlist
      .filter((item) => typeof item === 'string' && item.trim())
      .map((item) => item.trim())
  }
  if (Object.prototype.hasOwnProperty.call(body, 'dataDir')) {
    const dir = typeof body.dataDir === 'string' ? body.dataDir.trim() : ''
    if (dir) merged.dataDir = dir
    else delete merged.dataDir
  }
  if (Object.prototype.hasOwnProperty.call(body, 'defaultModel')) {
    if (typeof body.defaultModel !== 'string') {
      throw badInput('defaultModel 必须是字符串')
    }
    try {
      merged.defaultModel = normalizeDefaultModel(body.defaultModel)
    } catch (error) {
      throw Object.assign(new Error(String(error?.message ?? error)), { status: 400, code: 'BRIDGEDECK_MODEL_INVALID' })
    }
  }

  // 落盘前做一次 resolveConfig 预演，非法配置直接拒绝写盘（例如白名单里有相对路径）
  try {
    resolveConfig({
      host: cfg.host ?? '127.0.0.1',
      port: cfg.port ?? 51688,
      dataDir: merged.dataDir ?? cfg.dataDir,
      targetCwdAllowlist: merged.targetCwdAllowlist ?? cfg.targetCwdAllowlist ?? [],
      defaultModel: merged.defaultModel ?? cfg.defaultModel ?? '',
    })
  } catch (error) {
    throw Object.assign(new Error(String(error?.message ?? error)), { status: 400, code: error?.code ?? 'BRIDGEDECK_CONFIG' })
  }

  const content = `${JSON.stringify({ ...merged, updatedAt: new Date().toISOString() }, null, 2)}\n`
  const targets = [settingsFile]
  if (merged.dataDir && path.resolve(merged.dataDir) !== path.resolve(cfg.dataDir)) {
    targets.push(path.join(merged.dataDir, 'settings.json'))
  }
  for (const target of targets) {
    await fsp.mkdir(path.dirname(target), { recursive: true })
    await fsp.writeFile(target, content, 'utf8')
  }
  return { saved: merged, appliedAt: 'next-start', files: targets }
}
