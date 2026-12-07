// 执行器：把「一条派单」跑成一个 DSH 隔离会话。
//
// 真执行器只依赖两个宿主服务（见 docs/API-FINDINGS.md §1）：
//   ctx.agents.create({ sessionId, meta:{cwd}, agentOptions })
//   handle.agent.followup(...) / whenIdle() / cancel(...) / handle.dispose()
// 事件面用一次全局 `session/event` 订阅按 sessionId 路由（不劫持任何改写型钩子）。
//
// 测试用 createMockExecutor()，与真执行器同接口，不需要 DSH。
import { collectText, describeShape, extractToolInfo, normalizeSessionEvent } from './shapes.js'

export class BridgeDeckExecutorError extends Error {
  constructor(message, code = 'BRIDGEDECK_EXECUTOR') {
    super(message)
    this.name = 'BridgeDeckExecutorError'
    this.code = code
  }
}

/** 会话事件 → BridgeDeck 事件（kind 是给外部客户端看的稳定词表）。 */
export function toBridgeEvent(ev) {
  const { type, data } = ev
  switch (type) {
    case 'assistant/message': {
      const text = collectText(data)
      return text ? { kind: 'assistant', text } : { kind: 'session', type }
    }
    case 'user/message':
      return { kind: 'user', text: collectText(data) }
    case 'tool/result':
    case 'tool/call': {
      const info = extractToolInfo(data)
      return info ? { kind: 'tool', type, name: info.name, isError: info.isError } : { kind: 'session', type }
    }
    case 'turn/start':
      return { kind: 'status', status: 'turn-start' }
    case 'turn/end':
      return { kind: 'status', status: 'turn-end' }
    case 'step/start':
      return { kind: 'status', status: 'step-start' }
    case 'step/end':
      return { kind: 'status', status: 'step-end' }
    default:
      return { kind: 'session', type }
  }
}

export function createDshExecutor({ ctx, logger = console } = {}) {
  const routes = new Map() // sessionId → onEvent
  let probed = false
  let subscribed = false

  const onSessionEvent = (a, b) => {
    try {
      const ev = normalizeSessionEvent(a, b)
      if (!ev?.sessionId) return
      const sink = routes.get(ev.sessionId)
      if (!sink) return
      if (!probed) {
        probed = true
        logger.info?.(`[dsh-bridgedeck] shape-probe session/event type=${ev.type} data=${describeShape(ev.data)}`)
      }
      sink(toBridgeEvent(ev))
    } catch (error) {
      logger.warn?.(`[dsh-bridgedeck] session/event 处理失败：${error?.message ?? error}`)
    }
  }

  const disposeSubscription = () => {
    // ctx.on 的清理由 ctx.effect 拥有；这里只是尽力解绑（Cordis 未暴露 off 时忽略）
    try { ctx?.off?.('session/event', onSessionEvent) } catch { /* 忽略 */ }
  }

  function ensureSubscribed() {
    if (subscribed) return
    subscribed = true
    if (!ctx || typeof ctx.on !== 'function') return
    try {
      ctx.on('session/event', onSessionEvent)
    } catch (error) {
      logger.warn?.(`[dsh-bridgedeck] 订阅 session/event 失败：${error?.message ?? error}`)
    }
  }

  function service(name) {
    try {
      if (ctx && typeof ctx.get === 'function') return ctx.get(name)
      return ctx?.[name]
    } catch {
      return undefined
    }
  }

  return {
    kind: 'dsh',
    get disposed() { return false },
    /** 排障用：宿主是否具备派单所需的 agents 服务。 */
    diagnostics() {
      const agents = service('agents')
      return { hasAgents: Boolean(agents && typeof agents.create === 'function'), subscribed }
    },
    start({ task, prompt, cwd, onEvent }) {
      ensureSubscribed()
      const sessionId = `bd-${task.id}`
      routes.set(sessionId, onEvent)
      let cancelled = false
      let handle = null

      const promise = (async () => {
        const agents = service('agents')
        if (!agents || typeof agents.create !== 'function') {
          throw new BridgeDeckExecutorError(
            'ctx.agents 不可用：当前 profile 没有挂载 agent driver（dsh-agent-loop），无法创建隔离会话。',
            'BRIDGEDECK_NO_AGENT_SERVICE',
          )
        }
        onEvent({ kind: 'status', status: 'creating-session', sessionId })
        handle = await agents.create({
          sessionId,
          // meta.cwd 必须是绝对路径（dsh-session 校验），派单就在这个目录里干活
          meta: { cwd },
          agentOptions: {},
        })
        onEvent({ kind: 'status', status: 'agent-ready', sessionId })

        await handle.agent.followup({
          content: [{ type: 'text', text: prompt }],
          source: { kind: 'bridgedeck' },
        })
        await handle.agent.whenIdle()

        if (cancelled) throw new BridgeDeckExecutorError('任务已取消', 'BRIDGEDECK_CANCELLED')
        const result = readResult(service('sessions'), sessionId)
        onEvent({ kind: 'result', markdown: result.markdown, json: result.json })
        return result
      })().finally(() => {
        routes.delete(sessionId)
        try {
          const disposing = handle?.dispose?.()
          if (disposing && typeof disposing.catch === 'function') disposing.catch(() => {})
        } catch { /* 会话已释放 */ }
      })

      return {
        promise,
        cancel() {
          cancelled = true
          try { handle?.agent?.cancel?.({ kind: 'user' }) } catch { /* 忽略 */ }
        },
      }
    },
    dispose() {
      routes.clear()
      disposeSubscription()
    },
  }
}

/** 从会话日志里取最后一条 assistant 文本，作为结构化回执。 */
export function readResult(sessions, sessionId) {
  let messages = []
  try {
    const session = sessions?.get?.(sessionId)
    if (session && typeof session.deriveMessages === 'function') messages = session.deriveMessages() ?? []
  } catch { /* 会话已释放则只能给出空回执 */ }
  const lastAssistant = [...messages].reverse().find((m) => m && m.role === 'assistant')
  const markdown = lastAssistant ? collectText(lastAssistant, { maxChars: 60_000 }) : ''
  return {
    markdown,
    json: {
      sessionId,
      messageCount: messages.length,
      assistantMessages: messages.filter((m) => m && m.role === 'assistant').length,
      empty: markdown.length === 0,
    },
  }
}

/** 测试桩：不发任何真请求，按脚本产出事件。 */
export function createMockExecutor({ delayMs = 5, failWith = null, resultText } = {}) {
  return {
    kind: 'mock',
    diagnostics: () => ({ hasAgents: true, subscribed: true }),
    start({ task, prompt, onEvent }) {
      let cancelled = false
      let timer = null
      let rejectFn = null
      const promise = new Promise((resolve, reject) => {
        rejectFn = reject
        timer = setTimeout(() => {
          if (cancelled) return
          try {
            onEvent({ kind: 'assistant', text: '收到派单，开始处理。' })
            onEvent({ kind: 'tool', name: 'read', isError: false })
            if (failWith) throw new BridgeDeckExecutorError(failWith, 'BRIDGEDECK_MOCK_FAIL')
            const markdown = resultText ?? `# ${task.title}\n\n${prompt}\n\ncwd=${task.targetCwd}`
            const result = { markdown, json: { echo: prompt, cwd: task.targetCwd, mock: true } }
            onEvent({ kind: 'result', markdown, json: result.json })
            resolve(result)
          } catch (error) {
            reject(error)
          }
        }, delayMs)
      })
      return {
        promise,
        cancel() {
          cancelled = true
          if (timer) clearTimeout(timer)
          const error = new BridgeDeckExecutorError('任务已取消', 'BRIDGEDECK_CANCELLED')
          rejectFn?.(error)
        },
      }
    },
    dispose() {},
  }
}
