// 形状适配层：把 DSH 会话事件映射成 BridgeDeck 自己的事件。
//
// 背景（见 docs/API-FINDINGS.md §6）：本机安装只提供构建产物，`session/event` 的
// 精确 payload 与 `agent/assistant-stream` 的帧结构没有类型声明可查。所以这里一律
// **按多种候选形状探测**，取不到就返回 null，绝不抛异常、绝不瞎猜字段后广播错数据。
// 任何一次真实事件形状都能通过 `describeShape()` 记录进日志，装机后 5 分钟内可自证。

const TEXT_BLOCK_TYPES = new Set(['text', 'input_text', 'output_text'])

/** 从会话对象/载荷里尽量取出 sessionId。 */
export function extractSessionId(candidate) {
  if (!candidate) return null
  if (typeof candidate === 'string') return candidate
  for (const key of ['id', 'sessionId', 'session_id']) {
    const value = candidate[key]
    if (typeof value === 'string' && value) return value
  }
  if (candidate.session && typeof candidate.session === 'object') {
    return extractSessionId(candidate.session)
  }
  return null
}

/**
 * `ctx.on('session/event', …)` 的派发形态有三种可能：(session, event) / ({session,event}) / (event)。
 * 全部吃下，统一成 { sessionId, type, data, raw }。
 */
export function normalizeSessionEvent(a, b) {
  let session = null
  let event = null
  if (a && b && typeof a === 'object' && typeof b === 'object' && (b.type || b.eventType)) {
    session = a
    event = b
  } else if (a && typeof a === 'object' && a.session && a.event) {
    session = a.session
    event = a.event
  } else if (a && typeof a === 'object' && (a.type || a.eventType)) {
    event = a
    session = a.session ?? null
  }
  if (!event) return null
  const type = String(event.type ?? event.eventType ?? '')
  if (!type) return null
  return {
    sessionId: extractSessionId(session) ?? extractSessionId(event) ?? null,
    type,
    data: event.data ?? event.payload ?? null,
    at: event.at ?? event.time ?? event.createdAt ?? null,
  }
}

/**
 * 递归收集文本块。覆盖：{content:[{type:'text',text}]}、{text}、{delta}、
 * {message:{content:[…]}}、以及数组嵌套。深度与长度都设上限，防止病态数据。
 */
export function collectText(node, opts = {}) {
  const maxDepth = opts.maxDepth ?? 6
  const maxChars = opts.maxChars ?? 4000
  const parts = []
  const seen = new Set()

  const visit = (value, depth) => {
    if (value === null || value === undefined || depth > maxDepth) return
    if (parts.join('').length >= maxChars) return
    if (typeof value === 'string') { parts.push(value); return }
    if (typeof value === 'number' || typeof value === 'boolean') return
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return }
    if (typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)

    const blockType = typeof value.type === 'string' ? value.type : null
    if (blockType && TEXT_BLOCK_TYPES.has(blockType)) {
      if (typeof value.text === 'string') { parts.push(value.text); return }
      if (typeof value.content === 'string') { parts.push(value.content); return }
    }
    for (const key of ['text', 'delta']) {
      if (typeof value[key] === 'string' && !blockType) { parts.push(value[key]); return }
    }
    for (const key of ['content', 'message', 'messages', 'parts', 'value']) {
      if (value[key] !== undefined) visit(value[key], depth + 1)
    }
  }

  visit(node, 0)
  const text = parts.join('')
  return text.length > maxChars ? text.slice(0, maxChars) : text
}

/** 从工具事件里尽量取出工具名与成败。 */
export function extractToolInfo(data) {
  if (!data || typeof data !== 'object') return null
  const name = firstString(data, ['name', 'toolName', 'tool', 'tool_name'])
    ?? firstString(data.exec ?? {}, ['name', 'toolName'])
  if (!name) return null
  const isError = Boolean(data.isError ?? data.error ?? data.ok === false ?? data.result?.isError)
  return { name: String(name), isError }
}

function firstString(object, keys) {
  if (!object || typeof object !== 'object') return null
  for (const key of keys) {
    const value = object[key]
    if (typeof value === 'string' && value) return value
    if (value && typeof value === 'object') {
      const nested = firstString(value, ['name'])
      if (nested) return nested
    }
  }
  return null
}

export function isTerminalType(type) {
  return type === 'turn/end' || type === 'turn/end/cancelled'
}

/** 给日志用：只描述结构，不打印内容（避免把用户任务正文写进日志）。 */
export function describeShape(value, depth = 0) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return depth > 2 ? 'array' : `array(${value.length})[${value.length ? describeShape(value[0], depth + 1) : ''}]`
  if (typeof value === 'object') {
    if (depth > 2) return 'object'
    return `{${Object.keys(value).slice(0, 12).join(',')}}`
  }
  return typeof value
}
