// 运行时装配：配置 → 存储 → 队列/执行器 → 独立端口服务 → 独立工作区。
// 这一层不触碰任何 DSH 全局钩子，只在 ctx.effect 里持有自己的生命周期。
import os from 'node:os'
import path from 'node:path'
import { createCwdResolver, resolveRuntimeConfig } from './config.js'
import { openStore } from './store/db.js'
import { createRunner } from './runner/queue.js'
import { createDshExecutor } from './runner/executor.js'
import { createApiServer } from './server/http.js'
import { createQueries } from './engine/queries.js'
import { listHostModels, resolveModelSelection } from './engine/models.js'
import { createUiRouter } from './server/ui-router.js'
import { VERSION } from './version.js'

export { VERSION }

/**
 * @param {object} options
 * @param {object|null} options.ctx      Cordis 上下文（无 ctx 时仅用于本地测试：必须自带 executor）
 */
export function createRuntime({
  ctx = null,
  config = {},
  logger = console,
  executor = null,
  version = VERSION,
  cwd = process.cwd(),
  homeDir = os.homedir(),
  isWritable,
} = {}) {
  const cfg = resolveRuntimeConfig(config, { cwd, homeDir, isWritable })
  const store = openStore({ file: path.join(cfg.dataDir, 'bridgedeck.db'), logger })

  // 宿主服务按需取（ctx 可能没有某些服务；取不到就返回 undefined，由上层给出明确错误）
  const hostService = (name) => {
    try {
      return ctx && typeof ctx.get === 'function' ? ctx.get(name) : ctx?.[name]
    } catch {
      return undefined
    }
  }
  const modelHost = {
    get llm() { return hostService('llm') },
    get defaults() { return hostService('agentDefaultModel') },
  }
  const resolveModel = (requested) => resolveModelSelection({
    requested,
    configured: cfg.defaultModel,
    defaults: modelHost.defaults,
    llm: modelHost.llm,
  })

  const exec = executor ?? createDshExecutor({ ctx, logger, resolveModel })
  const runner = createRunner({
    store,
    executor: exec,
    maxConcurrent: cfg.maxConcurrent,
    taskTimeoutMs: cfg.taskTimeoutMs,
    defaultCwd: cfg.sandboxDir,
    resolveCwd: createCwdResolver(cfg),
    logger,
  })
  runner.engineInfo = { store: store.engine, fts: Boolean(store.fts), executor: exec.kind ?? 'dsh' }
  const recovered = runner.recoverOrphans?.() ?? 0
  if (recovered > 0) {
    logger.warn?.(`[dsh-bridgedeck] 启动收口：发现 ${recovered} 条上次遗留的 queued/running 孤儿任务，已标记为 failed`)
  }

  const queries = createQueries({
    store,
    runner,
    listModels: () => listHostModels({ llm: modelHost.llm, defaults: modelHost.defaults }),
    resolveModel,
  })
  const getCapabilities = async () => {
    const models = await queries.listModels()
    const hasAgents = Boolean(hostService('agents'))
    return {
      version,
      ready: started,
      sandboxDir: cfg.sandboxDir,
      targetCwdAllowlist: cfg.targetCwdAllowlist,
      hasAgentDriver: exec.kind !== 'dsh' || hasAgents,
      defaultModel: cfg.defaultModel || models?.defaultRef || null,
      configuredDefaultModel: cfg.defaultModel || '',
      hostDefaultModel: models?.defaultRef || null,
      maxConcurrent: cfg.maxConcurrent,
      taskTimeoutMs: cfg.taskTimeoutMs,
      engines: runner.engineInfo,
      constraints: {
        singleTurnPerDispatch: true,
        writableRootIsTargetCwd: true,
        crossDirRequiresSeparateDispatches: true,
      },
    }
  }
  const api = createApiServer({ runner, cfg, logger, version, queries, getCapabilities })
  const uiRouter = createUiRouter({ queries, runner, cfg, version, logger })
  let started = false
  let starting = false
  let workspace = null

  async function start() {
    if (started) return { cfg, port: api.address?.port }
    if (starting) throw new Error('BridgeDeck 正在启动中，请稍候')
    starting = true
    try {
      const { port } = await api.listen()
      workspace = await ensureWorkspace(ctx, cfg, logger)
      started = true
      logger.info?.(
        `[dsh-bridgedeck] 就绪 http://${cfg.host}:${port}（数据目录 ${cfg.dataDir}；沙箱 ${cfg.sandboxDir}；`
        + `存储 ${store.engine}${store.fts ? '+fts5' : ''}；MCP ${(await api.mcpAvailable()) ? '可用' : '不可用（走 /api 降级）'}）`,
      )
      if (cfg.tokenGenerated) {
        logger.info?.(`[dsh-bridgedeck] 首次启动已生成访问 token，保存在 ${cfg.tokenFile}（Bearer 鉴权已开启）`)
      }
      return { cfg, port }
    } catch (error) {
      started = false
      workspace = null
      try { await api.close() } catch { /* 忽略 */ }
      throw error
    } finally {
      starting = false
    }
  }

  async function stop() {
    started = false
    starting = false
    try { await api.close() } catch (error) { logger.warn?.(`[dsh-bridgedeck] 关闭服务失败：${error?.message ?? error}`) }
    try { runner.close() } catch { /* 忽略 */ }
    try { exec.dispose?.() } catch { /* 忽略 */ }
    try { store.close() } catch { /* 忽略 */ }
    workspace = null
  }

  return {
    cfg,
    store,
    runner,
    api,
    queries,
    uiRouter,
    getCapabilities,
    get ready() { return started },
    get workspace() { return workspace },
    start,
    stop,
  }
}

/**
 * 注册独立工作区（侧边栏里的一个项目分组）。
 * 失败不致命：没有该服务或写入失败时，派单仍在沙箱目录里跑，只是不额外挂项目。
 */
export async function ensureWorkspace(ctx, cfg, logger = console) {
  try {
    const registry = ctx?.get?.('workspaceRegistry') ?? ctx?.workspaceRegistry
    if (!registry || typeof registry.create !== 'function') {
      logger.info?.('[dsh-bridgedeck] 宿主未提供 workspaceRegistry，跳过独立工作区注册（不影响派单）')
      return null
    }
    const project = await registry.create(cfg.sandboxDir, cfg.workspaceTitle)
    logger.info?.(`[dsh-bridgedeck] 独立工作区就绪：${cfg.workspaceTitle} → ${cfg.sandboxDir}`)
    return project ?? null
  } catch (error) {
    logger.warn?.(`[dsh-bridgedeck] 独立工作区注册失败（不影响派单）：${error?.message ?? error}`)
    return null
  }
}
