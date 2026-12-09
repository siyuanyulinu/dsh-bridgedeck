// 独立端口服务：REST + SSE（+ /mcp 交给 mcp.js）。
// 只绑回环地址；除 /health 外全部要求 Bearer token（默认首次启动自动生成）。
import http from 'node:http'
import { URL } from 'node:url'
import { safeEqual, truncate } from '../util.js'
import { VERSION } from '../version.js'
import { createMcpHandler } from './mcp.js'

const MAX_BODY_BYTES = 1 << 20 // 1 MiB
const SERVICE = 'dsh-bridgedeck'

export function createApiServer({ runner, cfg, queries = null, getCapabilities = null, version = VERSION, logger = console } = {}) {
  const startedAt = Date.now()
  const mcp = createMcpHandler({ runner, cfg, queries, getCapabilities, version, logger })

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const code = error?.code
      // 请求体读坏了：带 Connection: close，避免 keep-alive 连接被复用成坏 socket
      if (code === 'BRIDGEDECK_BODY_TOO_LARGE' || code === 'BRIDGEDECK_BAD_JSON') {
        if (!res.headersSent) {
          sendJson(res, code === 'BRIDGEDECK_BODY_TOO_LARGE' ? 413 : 400, {
            error: { code, message: String(error?.message ?? error) },
          }, { Connection: 'close' })
        }
        return
      }
      logger.error?.(`[dsh-bridgedeck] 请求处理失败：${error?.stack ?? error}`)
      if (!res.headersSent) sendJson(res, 500, { error: { code: 'BRIDGEDECK_INTERNAL', message: String(error?.message ?? error) } })
      else try { res.end() } catch { /* 已断开 */ }
    })
  })

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    const pathname = url.pathname
    const method = req.method ?? 'GET'

    if (method === 'OPTIONS') {
      res.writeHead(204, allowedHeaders(req))
      return res.end()
    }

    if (pathname === '/health' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        name: SERVICE,
        version,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        port: server.address()?.port ?? cfg.port,
        host: cfg.host,
        engines: runner.engineInfo ?? null,
        stats: runner.stats,
      })
    }

    if (pathname.startsWith('/mcp')) {
      if (!authorized(req, url, { allowQueryToken: false })) return sendJson(res, 401, unauthorizedBody())
      const body = method === 'POST' ? await readJsonBody(req) : undefined
      return mcp.handle(req, res, body)
    }

    if (!pathname.startsWith('/api/')) return sendJson(res, 404, { error: { code: 'BRIDGEDECK_NOT_FOUND', message: `未知路径 ${pathname}` } })
    const isSseEndpoint = method === 'GET' && /^\/api\/events\/[^/]+$/.test(pathname)
    if (!authorized(req, url, { allowQueryToken: isSseEndpoint })) return sendJson(res, 401, unauthorizedBody())

    const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await readJsonBody(req) : null

    if (pathname === '/api/capabilities' && method === 'GET') {
      const cap = typeof getCapabilities === 'function'
        ? await getCapabilities()
        : {
          version,
          sandboxDir: cfg.sandboxDir,
          targetCwdAllowlist: cfg.targetCwdAllowlist,
          defaultModel: cfg.defaultModel || null,
          maxConcurrent: cfg.maxConcurrent,
          taskTimeoutMs: cfg.taskTimeoutMs,
          engines: runner.engineInfo ?? null,
        }
      return sendJson(res, 200, cap)
    }

    if (pathname === '/api/dispatch' && method === 'POST') {
      try {
        const result = runner.dispatch({
          prompt: body?.prompt,
          title: body?.title,
          targetCwd: body?.target_cwd ?? body?.targetCwd,
          project: body?.project,
          parentTaskId: body?.parent_task_id ?? body?.parentTaskId,
          model: body?.model,
          source: 'http',
        })
        return sendJson(res, 202, result)
      } catch (error) {
        const code = error?.code ?? 'BRIDGEDECK_DISPATCH_FAILED'
        const status = String(code).startsWith('BRIDGEDECK_') ? 400 : 500
        return sendJson(res, status, { error: { code, message: String(error?.message ?? error) } })
      }
    }

    if (pathname === '/api/tasks' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit') ?? 50)
      const status = url.searchParams.get('status')
      return sendJson(res, 200, { tasks: runner.list({ limit, status: status || null }) })
    }

    let match = pathname.match(/^\/api\/status\/([^/]+)$/)
    if (match && method === 'GET') {
      const task = runner.status(decodeURIComponent(match[1]))
      return task ? sendJson(res, 200, task) : sendJson(res, 404, { error: { code: 'BRIDGEDECK_NOT_FOUND', message: '任务不存在' } })
    }

    match = pathname.match(/^\/api\/cancel\/([^/]+)$/)
    if (match && method === 'POST') {
      const out = runner.cancel(decodeURIComponent(match[1]))
      return sendJson(res, out.ok ? 200 : 409, out)
    }

    match = pathname.match(/^\/api\/wait\/([^/]+)$/)
    if (match && method === 'POST') {
      const id = decodeURIComponent(match[1])
      const timeoutMs = Math.min(Math.max(Number(body?.timeout_ms ?? 30_000), 0), 300_000)
      const out = await runner.waitResult(id, { timeoutMs })
      if (!out.task) return sendJson(res, 404, { error: { code: 'BRIDGEDECK_NOT_FOUND', message: '任务不存在' } })
      return sendJson(res, 200, { task: out.task, timedOut: out.timedOut })
    }

    match = pathname.match(/^\/api\/events\/([^/]+)$/)
    if (match && method === 'GET') {
      const id = decodeURIComponent(match[1])
      const since = Number(url.searchParams.get('since') ?? 0)
      if (url.searchParams.get('follow') === '0') {
        return sendJson(res, 200, { events: replay(runner, id, since), task: runner.status(id) })
      }
      return openSse(req, res, id, since)
    }

    if (pathname === '/api/search' && method === 'GET') {
      const q = url.searchParams.get('q') ?? ''
      return sendJson(res, 200, { tasks: runner.search(q, 20) })
    }

    // ---- 只读查询（与 MCP 的 bridgedeck_diff / series / check_rules / lineage 同源实现）----
    if (queries) {
      if (pathname === '/api/models' && method === 'GET') {
        return sendJson(res, 200, await queries.listModels())
      }
      if (pathname === '/api/diff' && method === 'GET') {
        const left = url.searchParams.get('left')
        const right = url.searchParams.get('right')
        if (!left || !right) return sendJson(res, 400, { error: { code: 'BRIDGEDECK_BAD_INPUT', message: '需要 left 与 right' } })
        try {
          return sendJson(res, 200, queries.diff(left, right))
        } catch (error) {
          return sendJson(res, String(error?.code) === 'BRIDGEDECK_NOT_FOUND' ? 404 : 500, {
            error: { code: error?.code ?? 'BRIDGEDECK_DIFF_FAILED', message: String(error?.message ?? error) },
          })
        }
      }
      if (pathname === '/api/series' && method === 'GET') {
        const metric = url.searchParams.get('metric')
        if (!metric) return sendJson(res, 400, { error: { code: 'BRIDGEDECK_BAD_INPUT', message: '需要 metric' } })
        return sendJson(res, 200, queries.series({
          metricPath: metric,
          project: url.searchParams.get('project') ?? '',
          limit: Number(url.searchParams.get('limit') ?? 100),
        }))
      }
      if (pathname === '/api/gate' && method === 'GET') {
        return sendJson(res, 200, queries.checkRules({
          project: url.searchParams.get('project') ?? '',
          limit: Number(url.searchParams.get('limit') ?? 20),
        }))
      }
      if (pathname === '/api/lineage' && method === 'GET') {
        return sendJson(res, 200, queries.lineage({
          project: url.searchParams.get('project') ?? '',
          limit: Number(url.searchParams.get('limit') ?? 200),
        }))
      }
      if (pathname === '/api/rules' && method === 'GET') {
        return sendJson(res, 200, { rules: queries.listRules(url.searchParams.get('project') || null), ...queries.constants() })
      }
      if (pathname === '/api/rules' && method === 'POST') {
        try {
          return sendJson(res, 200, { rule: queries.saveRule(body ?? {}) })
        } catch (error) {
          return sendJson(res, 400, { error: { code: 'BRIDGEDECK_BAD_RULE', message: String(error?.message ?? error) } })
        }
      }
      if (pathname === '/api/rules/delete' && method === 'POST') {
        if (!body?.id) return sendJson(res, 400, { error: { code: 'BRIDGEDECK_BAD_INPUT', message: '需要 id' } })
        return sendJson(res, 200, { deleted: queries.deleteRule(String(body.id)) })
      }
    }

    return sendJson(res, 404, { error: { code: 'BRIDGEDECK_NOT_FOUND', message: `未知接口 ${method} ${pathname}` } })
  }

  function openSse(req, res, id, since) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...allowedHeaders(req),
    })
    res.write(': dsh-bridgedeck stream\n\n')
    let cursor = Number.isFinite(since) ? since : 0
    let closed = false
    const push = (event) => {
      if (closed) return
      if (typeof event.seq === 'number' && event.seq <= cursor) return
      cursor = typeof event.seq === 'number' ? event.seq : cursor
      res.write(`id: ${cursor}\nevent: ${event.kind ?? 'event'}\ndata: ${JSON.stringify(event)}\n\n`)
    }
    for (const event of replay(runner, id, cursor)) push(event)
    const unsubscribe = runner.subscribe(id, push)
    const heartbeat = setInterval(() => { if (!closed) res.write(': ping\n\n') }, 15_000)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()
    const cleanup = () => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      unsubscribe()
      try { res.end() } catch { /* 已断开 */ }
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
  }

  function authorized(req, url, { allowQueryToken = false } = {}) {
    if (!cfg.token) return true
    const header = String(req.headers.authorization ?? '')
    const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
    if (bearer) return safeEqual(bearer, cfg.token)
    if (allowQueryToken) {
      const fromQuery = url.searchParams.get('token') ?? ''
      if (fromQuery) return safeEqual(fromQuery, cfg.token)
    }
    return false
  }

  return {
    server,
    mcpAvailable: mcp.available,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(cfg.port, cfg.host, () => {
          server.removeListener('error', reject)
          resolve({ port: server.address()?.port, host: cfg.host })
        })
      })
    },
    close() {
      return new Promise((resolve) => {
        mcp.close?.()
        server.close(() => resolve())
        // 断开 SSE 长连接，避免 close 永远不回调
        try { server.closeAllConnections?.() } catch { /* 老版本 Node */ }
      })
    },
    get address() { return server.address() },
  }
}

/** 重放：把库里的 {seq,at,kind,data} 还原成与实时推送同形状的载荷。 */
export function replay(runner, taskId, since) {
  return runner.events(taskId, { since: Number(since) || 0 }).map((e) => ({
    ...(e.data ?? {}),
    kind: e.kind,
    seq: e.seq,
    at: e.at,
  }))
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  let overflow = false
  let discarded = 0
  const MAX_DRAIN = 16 << 20 // 超限后最多再丢弃 16 MiB，防止被无限灌数据
  for await (const chunk of req) {
    if (overflow) {
      discarded += chunk.length
      if (discarded > MAX_DRAIN) { try { req.destroy() } catch { /* 忽略 */ } break }
      continue
    }
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      overflow = true
      chunks.length = 0
      continue
    }
    chunks.push(chunk)
  }
  if (overflow) {
    const error = new Error('请求体超过 1 MiB 上限')
    error.code = 'BRIDGEDECK_BODY_TOO_LARGE'
    throw error
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    const error = new Error('请求体不是合法 JSON')
    error.code = 'BRIDGEDECK_BAD_JSON'
    throw error
  }
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload, null, 2)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  res.end(body)
}

const LOCAL_ORIGIN_RE = /^(https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?|dsh-app:\/\/app)$/i

function allowedHeaders(req) {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : ''
  const headers = {
    'Access-Control-Allow-Headers': 'authorization, content-type, mcp-session-id, mcp-protocol-version, last-event-id',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  }
  if (origin === 'null' || LOCAL_ORIGIN_RE.test(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
    headers.Vary = 'Origin'
  }
  return headers
}

function unauthorizedBody() {
  return {
    error: {
      code: 'BRIDGEDECK_UNAUTHORIZED',
      message: '缺少或错误的 Bearer token。token 在 <dataDir>/token，或用 ?token= 传给 SSE/EventSource。',
    },
  }
}

export { truncate }
