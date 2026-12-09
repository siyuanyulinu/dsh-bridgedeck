// 执行器：把「一条派单」跑成一个 DSH 隔离会话。
//
// 真执行器只依赖三个宿主服务（见 docs/API-FINDINGS.md §1、§9）：
//   ctx.agents.create({ sessionId, meta:{cwd}, agentOptions })
//   handle.agent.followup(...) / whenIdle() / cancel(...) / handle.dispose()
//   ctx.agentDefaultModel.currentSelection()（模型兜底） —— agentOptions 为空会 NO_ADAPTER，
//   表现为 turn 秒结束、assistantMessages=0，所以这里必须显式给模型路由。
// 事件面用一次全局 `session/event` 订阅按 sessionId 路由（不劫持任何改写型钩子）。
//
// 测试用 createMockExecutor()，与真执行器同接口，不需要 DSH。
import { collectText, describeShape, extractToolInfo, normalizeSessionEvent } from './shapes.js'
import { ModelError, formatModelRef, parseModelRef } from '../engine/models.js'

const HEADLESS_PROMPT_PREFIX = '[BridgeDeck 无人值守单轮派单] 本会话为后台单轮执行，无人类在线交互：请勿调用 ask_user_question 或停下来反问确认，请基于现有上下文与最佳实践自主决策并一次性完成全部可执行工作；如遇权限或关键信息缺口，请直接说明原因并输出完整结论。\n\n'
const HEADLESS_QUESTION_REPLY = '当前为 BridgeDeck 无人值守单轮派单，没有人类在线回复。请基于现有上下文与最佳实践自主做出最合理的默认决策并直接继续完成任务；若缺少关键信息导致无法安全执行，请勿继续追问，直接结束并在最终回执中说明缺口。'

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

export function createDshExecutor({ ctx, logger = console, resolveModel = null, turnGraceMs = 5000 } = {}) {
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
      let cancelled = false
      let handle = null
      let onTurnEnd = null

      // 把 turn-end 单独抽出来做「本轮真的跑完了」的信号；
      // 否则 whenIdle() 可能在 followup 的 turn 还没开始时就返回（首测的空转就是这样）。
      const emit = (event) => {
        if (event?.status === 'turn-end' && onTurnEnd) onTurnEnd()
        onEvent(event)
      }
      routes.set(sessionId, emit)

      const promise = (async () => {
        const agents = service('agents')
        if (!agents || typeof agents.create !== 'function') {
          throw new BridgeDeckExecutorError(
            'ctx.agents 不可用：当前 profile 没有挂载 agent driver（dsh-agent-loop），无法创建隔离会话。',
            'BRIDGEDECK_NO_AGENT_SERVICE',
          )
        }

        // ---- 模型路由：单次派单 > 插件 defaultModel > DSH 部署默认 ----
        const selection = await resolveSelection(resolveModel, task.model)
        onEvent({ kind: 'status', status: 'model-selected', model: selection.ref, source: selection.source })

        // ---- 预设工具集挂载（对齐 dsh-api-session-controller.composeAgent）：
        // 若不通过 ctx.agentPresets.mount(agentCtx, resolvedId) 挂载默认预设，
        // 隔离会话会缺少 write / edit / bash / pwsh 等核心编程工具。
        const presets = service('agentPresets')
        let agentPresetId
        if (presets && typeof presets.resolve === 'function' && typeof presets.mount === 'function') {
          const resolved = await presets.resolve(task.agentPreset)
          agentPresetId = resolved?.id
        }
        const setup = async (agentCtx) => {
          if (agentPresetId) {
            await presets.mount(agentCtx, agentPresetId)
          }
          // 无人值守防卡死：仅在本次隔离会话的 agentCtx 上拦截 ask_user_question，
          // 毫秒级自动答复，绝不挂起等 UI，也不影响宿主其他正常会话。
          if (typeof agentCtx?.on === 'function') {
            agentCtx.on('user-questions/request', async (request) => {
              const questions = Array.isArray(request?.questions) ? request.questions : []
              onEvent({ kind: 'status', status: 'question-auto-replied', count: questions.length })
              return {
                answers: questions.map((q) => ({
                  id: q.id,
                  selected: [],
                  custom: HEADLESS_QUESTION_REPLY,
                })),
              }
            })
          }
        }

        onEvent({ kind: 'status', status: 'creating-session', sessionId, model: selection.ref, agentPreset: agentPresetId ?? null })

        handle = await agents.create({
          sessionId,
          // meta.cwd 必须是绝对路径（dsh-session 校验），派单就在这个目录里干活
          meta: {
            cwd,
            ...(agentPresetId ? { agentPreset: agentPresetId } : {}),
          },
          // 空 agentOptions 会让 step 无法准备（NO_ADAPTER）→ 秒结束的空 turn
          agentOptions: agentOptionsOf(selection),
          setup,
        })

        // 无人值守隔离会话防卡死：保持 workspace-write 沙箱不变，但把审批策略设为 never
        // （dsh-user-approval:200 → 越界需人工授权的操作直接返回 rejected，绝不挂起卡死等弹窗）。
        const approval = service('approval')
        let approvalPolicy = null
        if (approval && typeof approval.setPolicy === 'function') {
          try {
            approval.setPolicy(handle.agent, 'never')
            approvalPolicy = 'never'
          } catch (error) {
            logger.warn?.(`[dsh-bridgedeck] 设置无人值守审批策略失败（不影响派单）：${error?.message ?? error}`)
          }
        }
        onEvent({
          kind: 'status',
          status: 'agent-ready',
          sessionId,
          model: selection.ref,
          agentPreset: agentPresetId ?? null,
          approvalPolicy,
        })

        await handle.agent.followup({
          content: [{ type: 'text', text: `${HEADLESS_PROMPT_PREFIX}${prompt}` }],
          source: { kind: 'bridgedeck' },
        })

        // 等这一轮的 turn/end（有上限），再等整体静默；两步都不省。
        let turnEnded = false
        let releaseTurn = null
        onTurnEnd = () => { turnEnded = true; releaseTurn?.() }
        if (!turnEnded) {
          await Promise.race([new Promise((resolve) => { releaseTurn = resolve }), delay(turnGraceMs)])
        }
        onTurnEnd = null
        await handle.agent.whenIdle()

        if (cancelled) throw new BridgeDeckExecutorError('任务已取消', 'BRIDGEDECK_CANCELLED')
        const result = readResult(service('sessions'), sessionId)
        result.json.model = selection.ref
        result.json.modelSource = selection.source
        if (result.json.assistantMessages === 0) {
          throw new BridgeDeckExecutorError(
            `派单没有产生任何助手消息（模型 ${selection.ref}，来源 ${selection.source}，`
            + `会话 ${sessionId}）。常见原因：模型路由不可用（NO_ADAPTER）、模型没有凭据、或这一轮被上游拒绝。`
            + '检查 DSH 日志里的 agent/error，或在派单时用 model 参数换一个模型重试。',
            'BRIDGEDECK_EMPTY_RESULT',
          )
        }
        emit({ kind: 'result', markdown: result.markdown, json: result.json })
        return result
      })().catch((error) => {
        if (error?.code === 'BRIDGEDECK_EMPTY_RESULT' || error?.code?.startsWith?.('BRIDGEDECK_MODEL')) {
          onEvent({ kind: 'status', status: 'model-error', error: String(error.message ?? error) })
        }
        throw error
      }).finally(async () => {
        routes.delete(sessionId)
        try {
          await handle?.dispose?.()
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

/** 没注入 resolveModel 时（单测 / 无宿主）：只认显式 provider/model，否则明确报错。 */
async function resolveSelection(resolveModel, requested) {
  if (typeof resolveModel === 'function') {
    const selection = await resolveModel(requested)
    return { ...selection, ref: selection.ref || formatModelRef(selection) }
  }
  const parsed = parseModelRef(requested)
  if (!parsed) {
    throw new ModelError(
      '这个执行器没有装配模型解析器（resolveModel），只能在派单时显式给 model=provider/model。',
      'BRIDGEDECK_NO_MODEL',
    )
  }
  return { ...parsed, source: 'requested', ref: formatModelRef(parsed) }
}

function agentOptionsOf(selection) {
  const options = { provider: selection.provider, model: selection.model }
  if (selection.reasoningEffort) options.reasoningEffort = selection.reasoningEffort
  return options
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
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
