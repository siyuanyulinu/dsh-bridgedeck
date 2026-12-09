// MCP 接入（Streamable HTTP，无状态模式）。
//
// 依赖 @modelcontextprotocol/sdk（声明在 package.json dependencies，装插件时由 pnpm 装好）。
// 开发期没有安装依赖时，会依次从 DSH 安装目录 / profile 目录解析，因此本机可以直接自测。
// 解析不到时不影响 REST/SSE：/mcp 返回 503，HTTP 降级通道照常工作。
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { truncate } from '../util.js'
import { VERSION } from '../version.js'

const require = createRequire(import.meta.url)
const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function resolveSdkDir() {
  const candidates = [
    SELF_DIR,
    process.env.BRIDGEDECK_SELF_DIR,
    process.env.DSH_INSTALL_DIR,
    process.env.DSH_PROFILE_DIR,
    process.cwd(),
  ].filter(Boolean)
  for (const base of candidates) {
    try {
      const resolved = require.resolve('@modelcontextprotocol/sdk/package.json', { paths: [base] })
      return path.dirname(resolved)
    } catch { /* 试下一个 */ }
  }
  return null
}

async function loadModuleFrom(sdkDir, subpath) {
  const resolved = require.resolve(`@modelcontextprotocol/sdk/${subpath}`, { paths: [sdkDir] })
  const mod = await import(pathToFileURL(resolved).href)
  return mod
}

/** 供测试/自检脚本按同一套解析规则加载 SDK 的其余子路径（如 client/index.js）。 */
export async function importFromSdk(subpath) {
  const sdkDir = resolveSdkDir()
  if (!sdkDir) throw new Error('MCP SDK 未找到')
  return loadModuleFrom(sdkDir, subpath)
}

let sdkPromise = null

export function loadMcpSdk() {
  if (sdkPromise) return sdkPromise
  sdkPromise = (async () => {
    const sdkDir = resolveSdkDir()
    if (!sdkDir) return null
    const mcpMod = await loadModuleFrom(sdkDir, 'server/mcp.js')
    const transportMod = await loadModuleFrom(sdkDir, 'server/streamableHttp.js')
    const McpServer = mcpMod.McpServer ?? mcpMod.default?.McpServer
    const StreamableHTTPServerTransport =
      transportMod.StreamableHTTPServerTransport ?? transportMod.default?.StreamableHTTPServerTransport
    if (!McpServer || !StreamableHTTPServerTransport) return null
    const zodMod = await loadZod(sdkDir)
    const z = zodMod?.z ?? zodMod?.default?.z ?? zodMod?.default ?? null
    return { sdkDir, McpServer, StreamableHTTPServerTransport, z }
  })().catch(() => null)
  return sdkPromise
}

/** zod 是 MCP SDK 自己的依赖；从 SDK 目录解析，保证版本一致。 */
async function loadZod(sdkDir) {
  const bases = [sdkDir, SELF_DIR, process.env.DSH_PROFILE_DIR].filter(Boolean)
  for (const base of bases) {
    try {
      const resolved = require.resolve('zod', { paths: [base] })
      return await import(pathToFileURL(resolved).href)
    } catch { /* 试下一个 */ }
  }
  return null
}

const TOOLS = [
  {
    name: 'bridgedeck_capabilities',
    title: '查询 BridgeDeck 能力与白名单边界',
    description: '返回本机 BridgeDeck 的真实运行能力：受管沙箱目录（sandboxDir）、允许派单的目录白名单（targetCwdAllowlist）、是否挂载 DSH agent driver、当前默认模型、并发与超时上限。首次派单前或遇到 BRIDGEDECK_CWD_DENIED 时应先调用本工具确认边界。',
    build: () => ({}),
  },
  {
    name: 'bridgedeck_dispatch',
    title: '派单给 DSH 隔离会话',
    description: [
      '把一个完整任务派给 DeepSeek Harness（DSH）的隔离会话执行。注意：本插件是任务派单通道，不是直接读写本地文件的工具。',
      '【重要边界】',
      '1) 可写范围即 target_cwd：子会话的沙箱根就是本次传入的 target_cwd（不传则落在受管沙箱 sandboxDir），子会话无法写入该目录树以外的文件；白名单（targetCwdAllowlist）只决定允许落到哪个目录，不会扩大单次派单的可写范围。跨目录改动必须拆成多次派单。',
      '2) 单轮即止（one turn）：一次派单只执行一个 turn，中途不能追问或纠偏，请一次性给足目标、上下文、约束与验收标准。',
      '3) 禁止混用桌面自动化：派单后切勿用 computer-use / 点屏幕打字补刀，否则两套写入路径叠加且不可追溯。若返回 BRIDGEDECK_CWD_DENIED，请先调 bridgedeck_capabilities 查看白名单，或请用户在 DSH「设置 → BridgeDeck」放行目录。',
    ].join(' '),
    build: (z) => ({
      prompt: z.string().describe('要交给 DSH 执行的完整任务正文（单轮即止，请一次给足上下文与验收要求）'),
      title: z.string().optional().describe('任务短标题，缺省取正文前 60 字'),
      target_cwd: z.string().optional().describe('可选：绝对路径。子会话的可写沙箱根即为此目录（写不了该目录树以外）；仅当真实路径位于受管沙箱或 targetCwdAllowlist 内才放行，不传则落在沙箱目录。跨目录改动请拆成多次派单。'),
      project: z.string().optional().describe('可选：项目名，门禁与指标演化按项目分组'),
      parent_task_id: z.string().optional().describe('可选：父任务 id，血缘图里的显式父边'),
      model: z.string().optional().describe('可选：本次派单用的模型，形如 provider/model。不传则用插件 defaultModel，再不然用 DSH 部署默认模型。'),
      wait_result_ms: z.number().int().min(0).max(600000).optional().describe('可选：派单后阻塞等待任务终态结果的毫秒数（走 waitResult），0 或省略表示不等待终态'),
      first_event_ms: z.number().int().min(0).max(60000).optional().describe('可选：派单后等待首个事件的毫秒数（通常在 queued/running 时即返回，不代表任务结束）'),
      wait_ms: z.number().int().min(0).max(600000).optional().describe('兼容参数（等同 first_event_ms，仅等首个事件而非终态）；如需等待终态结果请改用 wait_result_ms 或 bridgedeck_wait_result'),
    }),
  },
  {
    name: 'bridgedeck_status',
    title: '查询派单状态',
    description: '查询单个任务的状态与回执；不传 task_id 时返回最近任务列表。',
    build: (z) => ({
      task_id: z.string().optional().describe('任务 id；省略则返回最近任务'),
      limit: z.number().int().min(1).max(100).optional().describe('列表条数，默认 20'),
    }),
  },
  {
    name: 'bridgedeck_stream',
    title: '拉取流式进度',
    description: '游标式增量拉取：返回 seq 大于 since 的事件；follow_ms 内没有新事件就等到超时再返回，连续调用即等价于流式跟随。真正的服务端推送请用 SSE：GET /api/events/<task_id>?since=<seq>。',
    build: (z) => ({
      task_id: z.string().describe('任务 id'),
      since: z.number().int().min(0).optional().describe('上次返回的 next_cursor，默认 0'),
      follow_ms: z.number().int().min(0).max(60000).optional().describe('长轮询等待上限，默认 8000'),
    }),
  },
  {
    name: 'bridgedeck_wait_result',
    title: '等待结构化回执',
    description: '阻塞到任务进入终态（或超时），返回 Markdown + JSON 结构化结果。',
    build: (z) => ({
      task_id: z.string().describe('任务 id'),
      timeout_ms: z.number().int().min(0).max(600000).optional().describe('等待上限，默认 120000'),
    }),
  },
  {
    name: 'bridgedeck_cancel',
    title: '取消派单',
    description: '取消排队中或执行中的任务。',
    build: (z) => ({ task_id: z.string().describe('任务 id') }),
  },
  // ---- 只读查询（P2）：与 HTTP / 控制台共用同一套 engine 实现 ----
  {
    name: 'bridgedeck_search',
    title: '全文检索派单',
    description: '在派单标题、正文与回执里做全文检索（SQLite FTS5；缺 FTS 时退化为子串匹配）。',
    build: (z) => ({
      q: z.string().describe('检索词'),
      limit: z.number().int().min(1).max(100).optional().describe('返回条数，默认 20'),
    }),
  },
  {
    name: 'bridgedeck_diff',
    title: '两轮结构化对比',
    description: '对比两个派单任务的结构化回执 JSON 与 Markdown，给出数值 delta、增删改计数与 unified diff。',
    build: (z) => ({
      left_task_id: z.string().describe('左（较旧）任务 id'),
      right_task_id: z.string().describe('右（较新）任务 id'),
    }),
  },
  {
    name: 'bridgedeck_series',
    title: '指标演化与异常',
    description: '按 metric_path 抽取跨轮次数值序列，返回统计量（中位数/MAD/涨跌）与稳健 z 异常点。',
    build: (z) => ({
      metric_path: z.string().describe('指标路径，如 headline.arms.K_seg.strict 或 score'),
      project: z.string().optional().describe('项目名；省略则跨全部项目'),
      limit: z.number().int().min(1).max(500).optional().describe('最多取多少轮，默认 100'),
    }),
  },
  {
    name: 'bridgedeck_check_rules',
    title: '跑回归门禁',
    description: '对项目最近若干轮跑已配置的回归规则，返回门禁矩阵、通过率与最新结论（pass/fail/warn/nodata）。',
    build: (z) => ({
      project: z.string().describe('项目名（规则按项目隔离）'),
      limit: z.number().int().min(1).max(200).optional().describe('检查最近多少轮，默认 20'),
    }),
  },
  {
    name: 'bridgedeck_lineage',
    title: '血缘与异常雷达',
    description: '任务级血缘图：父任务边、同项目轮次链、共享产物热点，以及数值指标的异常点汇总。',
    build: (z) => ({
      project: z.string().optional().describe('只看某个项目；省略则全量'),
      limit: z.number().int().min(1).max(500).optional().describe('最多取多少任务，默认 200'),
    }),
  },
]

export function createMcpHandler({ runner, cfg, queries, getCapabilities = null, version = VERSION, logger = console } = {}) {
  const transports = new Set()

  async function handle(req, res, body) {
    const sdk = await loadMcpSdk()
    if (!sdk || !sdk.z) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'MCP SDK 不可用（未安装 @modelcontextprotocol/sdk）。请改用 HTTP 降级接口 /api/*。' },
        id: null,
      }))
      return
    }
    const server = buildServer(sdk, runner, queries)
    const transport = new sdk.StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // 无状态：每个请求独立，避免 sessionId 重连死循环
      enableJsonResponse: true,
    })
    transports.add({ server, transport })
    res.on('close', () => {
      try { transport.close?.() } catch { /* 忽略 */ }
      try { server.close?.() } catch { /* 忽略 */ }
      for (const item of transports) if (item.transport === transport) transports.delete(item)
    })
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  function buildServer(sdk, runnerRef, queriesRef) {
    const server = new sdk.McpServer({ name: 'dsh-bridgedeck', version }, { capabilities: { tools: {} } })
    for (const tool of TOOLS) {
      const schema = tool.build(sdk.z)
      const handler = (args) => runTool(tool.name, args, runnerRef, queriesRef, { cfg, getCapabilities, version })
      if (typeof server.registerTool === 'function') {
        server.registerTool(tool.name, { title: tool.title, description: tool.description, inputSchema: schema }, handler)
      } else {
        server.tool(tool.name, tool.description, schema, handler)
      }
    }
    return server
  }

  return {
    handle,
    available: async () => {
      const sdk = await loadMcpSdk()
      return Boolean(sdk && sdk.z)
    },
    close() {
      for (const { transport } of transports) {
        try { transport.close?.() } catch { /* 忽略 */ }
      }
      transports.clear()
    },
  }
}

/** 11 个工具的共用实现（MCP 与 REST/UI 语义一致，便于对照验收）。 */
export async function runTool(name, args = {}, runner, queries = null, extra = {}) {
  const ok = (payload) => ({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] })
  const bad = (code, message) => ({
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }, null, 2) }],
  })
  const need = (value, field) => {
    if (value === undefined || value === null || String(value).trim() === '') return bad('BRIDGEDECK_BAD_INPUT', `${field} 必填`)
    return null
  }
  const needQueries = () => (queries ? null : bad('BRIDGEDECK_NO_ENGINE', '只读查询未装配（缺少 queries）'))

  switch (name) {
    case 'bridgedeck_capabilities': {
      if (typeof extra.getCapabilities === 'function') {
        return ok(await extra.getCapabilities())
      }
      const cfg = extra.cfg ?? {}
      return ok({
        version: extra.version ?? VERSION,
        sandboxDir: cfg.sandboxDir ?? null,
        targetCwdAllowlist: cfg.targetCwdAllowlist ?? [],
        defaultModel: cfg.defaultModel || null,
        maxConcurrent: cfg.maxConcurrent ?? null,
        taskTimeoutMs: cfg.taskTimeoutMs ?? null,
        engines: runner?.engineInfo ?? null,
        constraints: {
          singleTurnPerDispatch: true,
          writableRootIsTargetCwd: true,
          crossDirRequiresSeparateDispatches: true,
        },
      })
    }

    case 'bridgedeck_dispatch': {
      if (!args.prompt || !String(args.prompt).trim()) return bad('BRIDGEDECK_BAD_INPUT', 'prompt 不能为空')
      let task
      try {
        task = runner.dispatch({
          prompt: args.prompt,
          title: args.title,
          targetCwd: args.target_cwd,
          project: args.project,
          parentTaskId: args.parent_task_id,
          model: args.model,
          source: 'mcp',
        })
      } catch (error) {
        return bad(error?.code ?? 'BRIDGEDECK_DISPATCH_FAILED', String(error?.message ?? error))
      }
      if (args.wait_result_ms && args.wait_result_ms > 0) {
        const out = await runner.waitResult(task.taskId, { timeoutMs: args.wait_result_ms })
        const finalTask = out.task ?? task
        return ok({
          task: finalTask,
          finished: ['succeeded', 'failed', 'cancelled', 'timeout'].includes(finalTask.status),
          timedOut: out.timedOut,
          markdown: finalTask.resultMarkdown ?? null,
          json: finalTask.resultJson ?? null,
          error: finalTask.error ?? null,
        })
      }
      const firstEventMs = args.first_event_ms ?? args.wait_ms ?? 0
      if (firstEventMs > 0) {
        const waited = await runner.waitFor(task.taskId, { since: 0, timeoutMs: firstEventMs })
        return ok({ task: waited.task ?? task, ...waited })
      }
      return ok({ task })
    }

    case 'bridgedeck_status': {
      if (!args.task_id) return ok({ tasks: runner.list({ limit: args.limit ?? 20 }) })
      const task = runner.status(args.task_id)
      if (!task) return bad('BRIDGEDECK_NOT_FOUND', `任务不存在：${args.task_id}`)
      return ok({ task })
    }

    case 'bridgedeck_stream': {
      if (!args.task_id) return bad('BRIDGEDECK_BAD_INPUT', 'task_id 必填')
      const since = args.since ?? 0
      const followMs = args.follow_ms ?? 8000
      const out = await runner.waitFor(args.task_id, { since, timeoutMs: followMs })
      const nextCursor = out.events.length ? out.events[out.events.length - 1].seq : since
      return ok({ task: out.task, events: out.events, next_cursor: nextCursor })
    }

    case 'bridgedeck_wait_result': {
      if (!args.task_id) return bad('BRIDGEDECK_BAD_INPUT', 'task_id 必填')
      const out = await runner.waitResult(args.task_id, { timeoutMs: args.timeout_ms ?? 120_000 })
      const task = out.task
      if (!task) return bad('BRIDGEDECK_NOT_FOUND', `任务不存在：${args.task_id}`)
      return ok({
        taskId: task.taskId,
        status: task.status,
        finished: ['succeeded', 'failed', 'cancelled', 'timeout'].includes(task.status),
        timedOut: out.timedOut,
        markdown: task.resultMarkdown ?? null,
        json: task.resultJson ?? null,
        error: task.error ?? null,
      })
    }

    case 'bridgedeck_cancel': {
      if (!args.task_id) return bad('BRIDGEDECK_BAD_INPUT', 'task_id 必填')
      const out = runner.cancel(args.task_id)
      return out.ok ? ok(out) : bad(out.error ?? 'BRIDGEDECK_CANCEL_FAILED', '取消失败')
    }

    // ------------------------------------------------------------ 只读查询
    case 'bridgedeck_search': {
      const missing = need(args.q, 'q') ?? needQueries()
      if (missing) return missing
      return ok({ tasks: queries.search(args.q, args.limit ?? 20) })
    }

    case 'bridgedeck_diff': {
      const missing = need(args.left_task_id, 'left_task_id') ?? need(args.right_task_id, 'right_task_id') ?? needQueries()
      if (missing) return missing
      try {
        return ok(queries.diff(args.left_task_id, args.right_task_id))
      } catch (error) {
        return bad(error?.code ?? 'BRIDGEDECK_DIFF_FAILED', String(error?.message ?? error))
      }
    }

    case 'bridgedeck_series': {
      const missing = need(args.metric_path, 'metric_path') ?? needQueries()
      if (missing) return missing
      try {
        const out = queries.series({ metricPath: args.metric_path, project: args.project ?? '', limit: args.limit ?? 100 })
        return ok({ metricPath: out.metricPath, project: out.project, stats: out.stats, anomalies: out.anomalies, series: out.series, markdown: out.markdown })
      } catch (error) {
        return bad(error?.code ?? 'BRIDGEDECK_SERIES_FAILED', String(error?.message ?? error))
      }
    }

    case 'bridgedeck_check_rules': {
      const missing = need(args.project, 'project') ?? needQueries()
      if (missing) return missing
      try {
        return ok(queries.checkRules({ project: args.project, limit: args.limit ?? 20 }))
      } catch (error) {
        return bad(error?.code ?? 'BRIDGEDECK_GATE_FAILED', String(error?.message ?? error))
      }
    }

    case 'bridgedeck_lineage': {
      const missing = needQueries()
      if (missing) return missing
      try {
        return ok(queries.lineage({ project: args.project ?? '', limit: args.limit ?? 200 }))
      } catch (error) {
        return bad(error?.code ?? 'BRIDGEDECK_LINEAGE_FAILED', String(error?.message ?? error))
      }
    }

    default:
      return bad('BRIDGEDECK_UNKNOWN_TOOL', `未知工具 ${name}（可用：${TOOLS.map((t) => t.name).join(', ')}）`)
  }
}

export { TOOLS, truncate }
