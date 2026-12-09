// 任务队列：排队、并发上限、超时、取消、事件订阅、结构化回执。
// 与执行器解耦（executor 接口：start({task,prompt,cwd,onEvent}) → {promise, cancel}）。
import { newTaskId, nowIso, truncate } from '../util.js'

export const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'timeout'])

export function isTerminal(task) {
  return Boolean(task && TERMINAL_STATUSES.has(task.status))
}

export function createRunner({
  store,
  executor,
  maxConcurrent = 2,
  taskTimeoutMs = 30 * 60 * 1000,
  defaultCwd,
  resolveCwd = null,
  logger = console,
  clock = Date.now,
} = {}) {
  if (!store) throw new Error('createRunner: 缺少 store')
  if (!executor) throw new Error('createRunner: 缺少 executor')

  const listeners = new Map() // taskId → Set<fn>
  const active = new Map() // taskId → { run, timer, cancelled }
  const waiting = []
  let closed = false

  function emit(taskId, payload) {
    const set = listeners.get(taskId)
    if (!set) return
    for (const fn of [...set]) {
      try { fn(payload) } catch (error) { logger.warn?.(`[dsh-bridgedeck] 事件订阅者异常：${error?.message ?? error}`) }
    }
  }

  function record(taskId, event) {
    if (closed) return null
    const stored = store.appendEvent(taskId, event.kind ?? 'event', event)
    const payload = { ...event, seq: stored.seq, at: stored.at }
    // 执行器解析出真实模型后（status 事件带 model），把任务行的 model 补齐，
    // 这样总览/详情看到的是"实际用的模型"，而不是派单时的意图。
    if (payload.model && typeof payload.model === 'string') {
      const current = store.getTask(taskId)
      if (current && !current.model) {
        try { store.updateTask(taskId, { model: payload.model }) } catch { /* 记录失败不影响事件流 */ }
      }
    }
    emit(taskId, payload)
    return payload
  }

  function view(task) {
    if (!task) return null
    return {
      taskId: task.id,
      title: task.title,
      status: task.status,
      project: task.project ?? null,
      parentTaskId: task.parentTaskId ?? null,
      model: task.model ?? null,
      targetCwd: task.targetCwd,
      sessionId: task.sessionId,
      source: task.source,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      endedAt: task.endedAt,
      error: task.error,
      resultMarkdown: task.resultMd ?? null,
      resultJson: task.resultJson ? safeParse(task.resultJson) : null,
    }
  }

  function dispatch({ prompt, title, targetCwd, project, parentTaskId, model, source = 'mcp' } = {}) {
    if (closed) throw new Error('BRIDGEDECK_CLOSED: runner 已关闭')
    const text = String(prompt ?? '').trim()
    if (!text) throw new Error('BRIDGEDECK_BAD_INPUT: prompt 不能为空')
    // target_cwd 白名单校验统一入口：不传 → 沙箱；传了 → 必须落在沙箱或报备白名单内
    const resolvedCwd = resolveCwd
      ? resolveCwd(targetCwd)
      : { cwd: targetCwd || defaultCwd }
    if (resolvedCwd?.error) {
      throw Object.assign(new Error(resolvedCwd.error), { code: resolvedCwd.code ?? 'BRIDGEDECK_CWD_DENIED' })
    }
    const id = newTaskId(clock())
    const task = {
      id,
      title: (title && String(title).trim()) || truncate(text.replace(/\s+/g, ' '), 60),
      prompt: text,
      status: 'queued',
      project: project ? String(project).trim() : null,
      parentTaskId: parentTaskId ? String(parentTaskId).trim() : null,
      model: model ? String(model).trim() || null : null,
      targetCwd: resolvedCwd.cwd,
      sessionId: `bd-${id}`,
      source,
      createdAt: nowIso(clock),
    }
    store.createTask(task)
    record(id, { kind: 'status', status: 'queued' })
    waiting.push(id)
    pump()
    return view(store.getTask(id))
  }

  function pump() {
    while (!closed && active.size < maxConcurrent && waiting.length) {
      const id = waiting.shift()
      const task = store.getTask(id)
      if (!task || isTerminal(task)) continue
      start(id, task)
    }
  }

  function start(id, task) {
    store.updateTask(id, { status: 'running', startedAt: nowIso(clock) })
    record(id, { kind: 'status', status: 'running' })

    const slot = { run: null, timer: null, cancelled: false, timedOut: false }
    active.set(id, slot)

    try {
      slot.run = executor.start({
        task,
        prompt: task.prompt,
        cwd: task.targetCwd,
        onEvent: (event) => {
          try { record(id, event) } catch (error) { logger.warn?.(`[dsh-bridgedeck] 记录事件失败：${error?.message ?? error}`) }
        },
      })
    } catch (error) {
      finish(id, 'failed', null, error?.message ?? String(error))
      return
    }

    slot.timer = setTimeout(() => {
      slot.timedOut = true
      try { slot.run?.cancel?.() } catch { /* 忽略 */ }
      // 不依赖执行器一定 settle：超时由队列自己收口
      finish(id, 'timeout', null, `任务超过 ${taskTimeoutMs}ms 未完成，已中止`)
    }, taskTimeoutMs)
    if (typeof slot.timer.unref === 'function') slot.timer.unref()

    Promise.resolve(slot.run.promise).then(
      (result) => {
        if (slot.timedOut) return finish(id, 'timeout', null, `任务超过 ${taskTimeoutMs}ms 未完成，已中止`)
        if (slot.cancelled) return finish(id, 'cancelled', null, '任务已取消')
        finish(id, 'succeeded', result ?? null, null)
      },
      (error) => {
        if (slot.timedOut) return finish(id, 'timeout', null, `任务超过 ${taskTimeoutMs}ms 未完成，已中止`)
        if (slot.cancelled || error?.code === 'BRIDGEDECK_CANCELLED') return finish(id, 'cancelled', null, '任务已取消')
        finish(id, 'failed', null, error?.message ?? String(error))
      },
    )
  }

  function finish(id, status, result, error) {
    if (closed) return // 卸载后迟到的 promise 不再碰已关闭的存储
    const current = store.getTask(id)
    if (!current || isTerminal(current)) return // 幂等：超时先收口后，迟到的 promise 不再改状态
    const slot = active.get(id)
    if (slot) {
      if (slot.timer) clearTimeout(slot.timer)
      active.delete(id)
    }
    const endedAt = nowIso(clock)
    store.updateTask(id, {
      status,
      endedAt,
      error: error ? truncate(error, 2000) : null,
      resultMd: result?.markdown ?? null,
      resultJson: result?.json ? JSON.stringify(result.json) : null,
    })
    record(id, {
      kind: 'done',
      status,
      error: error ?? null,
      markdown: result?.markdown ?? null,
      json: result?.json ?? null,
    })
    pump()
  }

  function cancel(id) {
    const task = store.getTask(id)
    if (!task) return { ok: false, error: 'BRIDGEDECK_NOT_FOUND' }
    if (isTerminal(task)) return { ok: false, error: 'BRIDGEDECK_ALREADY_FINISHED', status: task.status }
    const idx = waiting.indexOf(id)
    if (idx >= 0) {
      waiting.splice(idx, 1)
      finish(id, 'cancelled', null, '任务在排队阶段被取消')
      return { ok: true, status: 'cancelled' }
    }
    const slot = active.get(id)
    if (slot) {
      slot.cancelled = true
      try { slot.run?.cancel?.() } catch { /* 忽略 */ }
      return { ok: true, status: 'cancelling' }
    }
    return { ok: false, error: 'BRIDGEDECK_NOT_RUNNING' }
  }

  function events(id, { since = 0, limit = 2000 } = {}) {
    return store.listEvents(id, { since, limit })
  }

  function subscribe(id, fn) {
    if (!listeners.has(id)) listeners.set(id, new Set())
    listeners.get(id).add(fn)
    return () => {
      const set = listeners.get(id)
      if (!set) return
      set.delete(fn)
      if (!set.size) listeners.delete(id)
    }
  }

  /** 长轮询：等到有新事件（seq > since）或任务终态，最多 timeoutMs。 */
  function waitFor(id, { since = 0, timeoutMs = 30_000 } = {}) {
    return new Promise((resolve) => {
      let settled = false
      let timer = null
      let unsubscribe = null
      const settle = (value) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (unsubscribe) unsubscribe()
        resolve(value)
      }
      const collect = (extra) => {
        const list = store.listEvents(id, { since })
        return { events: list, task: view(store.getTask(id)), ...extra }
      }
      unsubscribe = subscribe(id, (payload) => {
        if (payload.seq > since) settle(collect())
      })
      const existing = store.listEvents(id, { since })
      if (existing.length) return settle(collect())
      if (isTerminal(store.getTask(id))) return settle(collect())
      timer = setTimeout(() => settle(collect()), timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
    })
  }

  /**
   * 等任务进入终态（不是"等到下一个事件"）。
   * 返回 { task, timedOut }：timedOut=true 表示还在跑，调用方自行决定继续等还是放弃。
   */
  function waitResult(id, { timeoutMs = 120_000 } = {}) {
    return new Promise((resolve) => {
      let finished = false
      let timer = null
      let poll = null
      let unsubscribe = null
      const finish = (timedOut) => {
        if (finished) return
        finished = true
        if (timer) clearTimeout(timer)
        if (poll) clearInterval(poll)
        if (unsubscribe) unsubscribe()
        resolve({ task: view(store.getTask(id)), timedOut: Boolean(timedOut) })
      }
      const task = store.getTask(id)
      if (!task) { finished = true; resolve({ task: null, timedOut: false }); return }
      if (isTerminal(task)) { finished = true; resolve({ task: view(task), timedOut: false }); return }
      unsubscribe = subscribe(id, (payload) => { if (payload.kind === 'done') finish(false) })
      // 兜底轮询：正常由 subscribe 零延迟触发，轮询仅防订阅丢失
      poll = setInterval(() => {
        const current = store.getTask(id)
        if (!current || isTerminal(current)) finish(false)
      }, 750)
      if (typeof poll.unref === 'function') poll.unref()
      timer = setTimeout(() => finish(true), timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
    })
  }

  function status(id) {
    return view(store.getTask(id))
  }

  function list({ limit = 50, status: statusFilter = null } = {}) {
    return store.listTasks({ limit, status: statusFilter }).map(view)
  }

  function search(q, limit = 20) {
    return store.search(q, limit).map(view)
  }

  function close() {
    if (closed) return
    closed = true
    waiting.length = 0
    for (const [id, slot] of [...active.entries()]) {
      slot.cancelled = true
      try { slot.run?.cancel?.() } catch { /* 忽略 */ }
      if (slot.timer) clearTimeout(slot.timer)
      active.delete(id)
    }
    listeners.clear()
    // 卸载时把未收口的任务标成 cancelled，避免库里留下永远 running 的脏状态
    try {
      for (const task of store.listTasks({ limit: 1000 })) {
        if (isTerminal(task)) continue
        try {
          store.updateTask(task.id, { status: 'cancelled', endedAt: nowIso(clock), error: '插件卸载时任务被中止' })
        } catch { /* 单条失败不影响其它 */ }
      }
    } catch { /* 存储已不可用 */ }
  }

  /** 启动时收口上次异常退出/热重载遗留的 queued/running 孤儿任务，避免状态永远卡在 running。 */
  function recoverOrphans(reason = '插件重启，任务中断') {
    let count = 0
    const endedAt = nowIso(clock)
    try {
      for (const task of store.listTasks({ limit: 1000 })) {
        if (isTerminal(task)) continue
        try {
          store.updateTask(task.id, { status: 'failed', endedAt, error: truncate(reason, 2000) })
          record(task.id, { kind: 'done', status: 'failed', error: reason, markdown: null, json: null })
          count += 1
        } catch { /* 单条失败不影响其它 */ }
      }
    } catch { /* 忽略 */ }
    return count
  }

  return {
    dispatch, cancel, status, list, search, events, subscribe, waitFor, waitResult, recoverOrphans, close,
    get stats() { return { queued: waiting.length, running: active.size, maxConcurrent } },
  }
}

function safeParse(text) {
  try { return JSON.parse(text) } catch { return null }
}
