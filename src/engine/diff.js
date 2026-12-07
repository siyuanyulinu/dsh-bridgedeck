// 两轮 Diff 引擎：Python `core/diff_engine.py` 的等价移植。
// 语义要点（逐条对齐原实现，测试里有对照用例）：
//   * 类型不同先判类型：bool 与数字是不同类型（`True` 不等于 `1`）；`1` 与 `1.0` 同属数字，不报差异。
//   * 数字差异带 numeric_delta 与 pct_change（左值为 0 时 pct 为 null）。
//   * dict 按键的并集**排序**遍历；list 按下标遍历（长度差补 added/removed）。
//   * max_entries 截断（默认 2000）。
//   * 除结构化 JSON 外，还给 Markdown 的 unified diff（n=2，与 difflib 逐字符一致）。
import { pyRound, unifiedDiff } from './difflib.js'

export const MAX_DIFF_ENTRIES = 2000

/** Python 的 type() 标签；bool 与 number 必须区分。 */
export function typeTag(value) {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'object') return 'object'
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'string') return 'string'
  return 'other'
}

/** Python 的 `_is_number`：bool 不算数字，NaN/Infinity 不算（math.isfinite）。 */
export function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * @param {unknown} left
 * @param {unknown} right
 * @param {number} maxEntries
 * @returns {Array<{path:string,kind:string,left:unknown,right:unknown,numericDelta?:number,pctChange?:number|null}>}
 */
export function diffJson(left, right, maxEntries = MAX_DIFF_ENTRIES) {
  const entries = []

  const numeric = (a, b, path) => {
    const fa = Number(a)
    const fb = Number(b)
    if (fa === fb) return
    const delta = fb - fa
    const pct = fa !== 0 ? (delta / Math.abs(fa)) * 100 : null
    const entry = {
      path: path || '$',
      kind: 'changed',
      left: a,
      right: b,
      numericDelta: pyRound(delta, 8),
    }
    if (pct !== null) entry.pctChange = pyRound(pct, 4)
    else entry.pctChange = null
    entries.push(entry)
  }

  const walk = (a, b, path) => {
    if (entries.length >= maxEntries) return
    const ta = typeTag(a)
    const tb = typeTag(b)

    if (ta !== tb) {
      if (isNumber(a) && isNumber(b)) {
        numeric(a, b, path)
        return
      }
      entries.push({ path: path || '$', kind: 'type_changed', left: a, right: b })
      return
    }

    if (ta === 'object') {
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
      for (const key of keys) {
        if (entries.length >= maxEntries) return
        const childPath = path ? `${path}.${key}` : String(key)
        const hasA = Object.prototype.hasOwnProperty.call(a, key)
        const hasB = Object.prototype.hasOwnProperty.call(b, key)
        if (!hasA) entries.push({ path: childPath, kind: 'added', left: null, right: b[key] })
        else if (!hasB) entries.push({ path: childPath, kind: 'removed', left: a[key], right: null })
        else walk(a[key], b[key], childPath)
      }
      return
    }

    if (ta === 'array') {
      const maxLen = Math.max(a.length, b.length)
      for (let index = 0; index < maxLen; index++) {
        if (entries.length >= maxEntries) return
        const childPath = `${path}[${index}]`
        if (index >= a.length) entries.push({ path: childPath, kind: 'added', left: null, right: b[index] })
        else if (index >= b.length) entries.push({ path: childPath, kind: 'removed', left: a[index], right: null })
        else walk(a[index], b[index], childPath)
      }
      return
    }

    if (ta === 'number') {
      numeric(a, b, path)
      return
    }

    if (a !== b) entries.push({ path: path || '$', kind: 'changed', left: a, right: b })
  }

  walk(left, right, '')
  return entries
}

/** Python `str.splitlines()` 的常见行为（\n / \r\n / \r / \v / \f / \x1c-\x1e / \x85 / \u2028 / \u2029）。 */
export function splitLines(text) {
  if (typeof text !== 'string' || text === '') return []
  const lines = []
  let current = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1
      lines.push(current)
      current = ''
      continue
    }
    if (ch === '\n' || ch === '\v' || ch === '\f' || ch === '\u0085' || ch === '\u2028' || ch === '\u2029'
      || ch === '\u001c' || ch === '\u001d' || ch === '\u001e') {
      lines.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (current !== '') lines.push(current)
  return lines
}

/**
 * 两轮对比：结构差异 + Markdown diff。对应 `diff_missions()`。
 * @param {{id:string, resultJson?:unknown, resultMarkdown?:string, title?:string}} left
 * @param {{id:string, resultJson?:unknown, resultMarkdown?:string, title?:string}} right
 */
export function diffMissions(left, right, { maxEntries = MAX_DIFF_ENTRIES, contextLines = 2 } = {}) {
  if (!left) throw new KeyError(`Mission not found: ${left?.id ?? 'unknown'}`)
  if (!right) throw new KeyError(`Mission not found: ${right?.id ?? 'unknown'}`)

  const entries = diffJson(left.resultJson ?? {}, right.resultJson ?? {}, maxEntries)
  const added = entries.filter((e) => e.kind === 'added').length
  const removed = entries.filter((e) => e.kind === 'removed').length
  const changed = entries.filter((e) => e.kind === 'changed' || e.kind === 'type_changed').length
  const numeric = entries.filter((e) => e.numericDelta !== undefined && e.numericDelta !== null).length

  const markdownDiffLines = unifiedDiff(
    splitLines(left.resultMarkdown ?? ''),
    splitLines(right.resultMarkdown ?? ''),
    {
      fromFile: `${left.id}.reply.md`,
      toFile: `${right.id}.reply.md`,
      lineterm: '',
      n: contextLines,
    },
  )

  return {
    leftId: left.id,
    rightId: right.id,
    totalChanges: entries.length,
    addedCount: added,
    removedCount: removed,
    changedCount: changed,
    numericChanges: numeric,
    entries,
    markdownDiffLines,
    titleLeft: left.title ?? null,
    titleRight: right.title ?? null,
  }
}

export class KeyError extends Error {
  constructor(message) {
    super(message)
    this.name = 'KeyError'
    this.code = 'BRIDGEDECK_NOT_FOUND'
  }
}

/** 渲染成给人看的 Markdown（控制台与 MCP 回执共用）。 */
export function renderDiffMarkdown(result) {
  const head = [
    `# 两轮对比：${result.leftId} → ${result.rightId}`,
    '',
    `- 结构差异 ${result.totalChanges} 条（新增 ${result.addedCount} / 删除 ${result.removedCount} / 变更 ${result.changedCount}，其中数值变化 ${result.numericChanges}）`,
  ]
  const rows = result.entries.slice(0, 200).map((entry) => {
    const delta = entry.numericDelta !== undefined && entry.numericDelta !== null
      ? `（Δ ${entry.numericDelta}${entry.pctChange !== null && entry.pctChange !== undefined ? `，${entry.pctChange}%` : ''}）`
      : ''
    return `- \`${entry.path}\` ${entry.kind}${delta}`
  })
  const md = result.markdownDiffLines.length
    ? ['', '## Markdown 差异', '', '```diff', ...result.markdownDiffLines.slice(0, 400), '```']
    : ['', '（Markdown 无差异）']
  return [...head, ...rows, ...md].join('\n')
}
