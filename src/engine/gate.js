// 科学回归门禁：Python `core/regression_guard.py` 的等价移植（不含其 CLI/API 外壳）。
//
// 规则语义（与原实现逐条对齐，测试里有对照用例）：
//   * metric_path 只支持 dict 下标 + 非负 list 下标；拒绝空段、前后空白、`__` 双下划线。
//   * 路径缺失或值为 null → passed=None（记 missing，不算失败，避免"这轮没报指标"被当成回归）。
//   * bool 与数字不同类：`True >= 1` 是类型错误，不是通过。
//   * 不可比的一对（str vs int、bool 比大小、list 值…）→ 失败单元格 + 解释性消息（规则确实没被满足）。
//   * 每轮 overall：有 error 级失败 → fail；只有 warning 级失败 → warn；全 missing → nodata；否则 pass。
import { pyRepr } from './difflib.js'

export const OPERATORS = ['>=', '<=', '>', '<', '==', '!=']
export const ORDERING_OPERATORS = new Set(['>=', '<=', '>', '<'])
export const SEVERITIES = ['error', 'warning']

/** Python `_kind`：bool 不算 number。 */
export function valueKind(value) {
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number' && Number.isFinite(value)) return 'number'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'string') return 'string'
  return 'other'
}

function pyTypeName(value) {
  if (value === null || value === undefined) return 'NoneType'
  if (Array.isArray(value)) return 'list'
  if (typeof value === 'object') return 'dict'
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number') return 'int'
  if (typeof value === 'string') return 'str'
  return typeof value
}

const KEY_RE = /^[^.[\]]+/
const INDEX_RE = /^\[(\d+)\]/

/**
 * `a.b[0].c` → `['a','b',0,'c']`；不可用返回 null。
 * @param {string} path
 * @returns {Array<string|number>|null}
 */
export function parseMetricPath(path) {
  if (typeof path !== 'string') return null
  const text = path.trim()
  if (!text) return null
  /** @type {Array<string|number>} */
  const segments = []
  let pos = 0
  let needKey = true
  while (pos < text.length) {
    if (needKey) {
      const match = KEY_RE.exec(text.slice(pos))
      if (!match) return null
      const key = match[0]
      if (!key.trim() || key.trim() !== key) return null
      if (key.includes('__')) return null
      segments.push(key)
      pos += key.length
      needKey = false
      continue
    }
    const indexMatch = INDEX_RE.exec(text.slice(pos))
    if (indexMatch) {
      segments.push(Number(indexMatch[1]))
      pos += indexMatch[0].length
      continue
    }
    if (text[pos] === '.') {
      pos += 1
      needKey = true
      continue
    }
    return null
  }
  if (needKey) return null
  return segments.length ? segments : null
}

/**
 * 在数据里解析指标路径，只做 dict/list 下标，绝不 eval。
 * @returns {{found:boolean, value:unknown}}
 */
export function resolveMetricPath(data, path) {
  const segments = parseMetricPath(path)
  if (segments === null) return { found: false, value: null }
  let current = data
  for (const segment of segments) {
    if (typeof segment === 'number') {
      if (!Array.isArray(current) || segment >= current.length) return { found: false, value: null }
      current = current[segment]
    } else {
      if (current === null || typeof current !== 'object' || Array.isArray(current)) return { found: false, value: null }
      if (!Object.prototype.hasOwnProperty.call(current, segment)) return { found: false, value: null }
      current = current[segment]
    }
  }
  return { found: true, value: current }
}

/** 与 Python `compare_values` 等价；不可比时抛 TypeError（消息同原文）。 */
export function compareValues(actual, operator, threshold) {
  if (!OPERATORS.includes(operator)) throw new Error(`unsupported operator: ${pyRepr(operator)}`)

  const leftKind = valueKind(actual)
  const rightKind = valueKind(threshold)
  if (leftKind !== rightKind) {
    throw new TypeError(`cannot compare ${leftKind} value ${pyRepr(actual)} with ${rightKind} threshold ${pyRepr(threshold)}`)
  }
  if (leftKind === 'other') {
    throw new TypeError(`cannot compare unsupported value type ${pyTypeName(actual)}`)
  }

  if (leftKind === 'number') {
    const left = finiteFloat(actual)
    const right = finiteFloat(threshold)
    if (operator === '>=') return left >= right
    if (operator === '<=') return left <= right
    if (operator === '>') return left > right
    if (operator === '<') return left < right
    if (operator === '==') return left === right
    return left !== right
  }

  if (leftKind === 'bool') {
    if (ORDERING_OPERATORS.has(operator)) throw new TypeError(`operator ${pyRepr(operator)} is undefined for bool operands`)
    const equal = Boolean(actual) === Boolean(threshold)
    return operator === '==' ? equal : !equal
  }

  // 字符串：相等是精确比较，大小按字典序（确定性）
  const left = String(actual)
  const right = String(threshold)
  if (operator === '>=') return left >= right
  if (operator === '<=') return left <= right
  if (operator === '>') return left > right
  if (operator === '<') return left < right
  if (operator === '==') return left === right
  return left !== right
}

function finiteFloat(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) throw new TypeError(`non-finite number ${pyRepr(value)} cannot be compared`)
  return number
}

/** 规则可用性校验（对应 `_check_rule_usable`）。抛 Error 表示规则非法。 */
export function checkRuleUsable(rule) {
  for (const field of ['id', 'project', 'name', 'metricPath']) {
    const value = rule[field]
    if (typeof value !== 'string' || !value.trim()) throw new Error(`rule ${field} must be a non-empty string`)
    if (value !== value.trim()) throw new Error(`rule ${field} must not have surrounding whitespace`)
  }
  if (parseMetricPath(rule.metricPath) === null) throw new Error(`invalid metric_path: ${pyRepr(rule.metricPath)}`)
  if (!OPERATORS.includes(rule.operator)) throw new Error(`unsupported operator: ${pyRepr(rule.operator)}`)
  const kind = valueKind(rule.threshold)
  if (kind === 'other') throw new Error(`threshold must be a number, string or bool (got ${pyTypeName(rule.threshold)})`)
  if (kind === 'number' && !Number.isFinite(Number(rule.threshold))) {
    throw new Error(`threshold must be a finite number (got ${pyRepr(rule.threshold)}): a rule that can never be satisfied must not be stored`)
  }
  if (!SEVERITIES.includes(rule.severity ?? 'error')) throw new Error(`severity must be error or warning`)
}

/**
 * 一条规则 × 一轮数据。
 * @returns {{ruleId:string, passed:boolean|null, actual:unknown, message:string}}
 */
export function evaluateCell(rule, data) {
  const isObject = data !== null && typeof data === 'object' && !Array.isArray(data)
  const { found, value } = isObject ? resolveMetricPath(data, rule.metricPath) : { found: false, value: null }

  if (!found) {
    return {
      ruleId: rule.id, passed: null, actual: null,
      message: `path '${rule.metricPath}' is missing from this round`,
    }
  }
  if (value === null || value === undefined) {
    return {
      ruleId: rule.id, passed: null, actual: null,
      message: `path '${rule.metricPath}' is null in this round`,
    }
  }

  let passed
  try {
    passed = compareValues(value, rule.operator, rule.threshold)
  } catch (error) {
    return {
      ruleId: rule.id, passed: false, actual: value,
      message: `${rule.metricPath} = ${pyRepr(value)} not comparable: ${error?.message ?? error}`,
    }
  }

  const verdict = passed ? 'satisfies' : 'violates'
  return {
    ruleId: rule.id, passed, actual: value,
    message: `${rule.metricPath} = ${pyRepr(value)} ${verdict} ${rule.operator} ${pyRepr(rule.threshold)}`,
  }
}

/** 一轮的 overall（对应 `_mission_overall`）。 */
export function missionOverall(cells, rulesById) {
  if (!cells.length) return 'nodata'
  let errorFailed = false
  let warningFailed = false
  let passed = 0
  for (const cell of cells) {
    if (cell.passed === null) continue
    if (cell.passed) {
      passed += 1
      continue
    }
    const rule = rulesById.get(cell.ruleId)
    if (rule && rule.severity === 'warning') warningFailed = true
    else errorFailed = true
  }
  if (errorFailed) return 'fail'
  if (warningFailed) return 'warn'
  if (passed === 0) return 'nodata'
  return 'pass'
}

/**
 * 门禁矩阵（对应 `evaluate_project`）：规则 × 最近 N 轮。
 * @param {object} options
 * @param {Array<{id:string, project?:string|null, resultJson?:unknown, timestamp?:string|null}>} options.tasks 已按时间倒序
 * @param {Array<object>} options.rules 该项目全部规则（含 disabled）
 * @param {string} options.project
 * @param {number} [options.limit]
 */
export function evaluateProject({ tasks = [], rules = [], project, limit = 20 }) {
  const projectKey = String(project ?? '').trim().toLowerCase()
  const configured = rules.map(normalizeRule)
  const projectRules = configured.filter((rule) => String(rule.project ?? '').trim().toLowerCase() === projectKey)
  const activeRules = projectRules.filter((rule) => rule.enabled !== false)

  const limitN = Math.max(0, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 20)
  const rounds = tasks
    .filter((task) => String(task.project ?? '').trim().toLowerCase() === projectKey && task.resultJson != null)
    .slice(0, limitN)

  const rulesById = new Map(activeRules.map((rule) => [rule.id, rule]))
  const missions = rounds.map((task) => {
    const cells = activeRules.map((rule) => evaluateCell(rule, task.resultJson))
    return {
      missionId: task.id,
      timestamp: task.timestamp ?? null,
      passedCount: cells.filter((cell) => cell.passed === true).length,
      failedCount: cells.filter((cell) => cell.passed === false).length,
      missingCount: cells.filter((cell) => cell.passed === null).length,
      overall: missionOverall(cells, rulesById),
      cells,
    }
  })

  const passCount = missions.filter((item) => item.overall === 'pass').length
  return {
    project,
    rules: projectRules,
    missions,
    passRate: missions.length ? Math.round((passCount / missions.length) * 10000) / 10000 : 0,
    latestOverall: missions.length ? missions[0].overall : 'nodata',
  }
}

/** 把外部传入的规则补齐默认值（severity=error / enabled=true / createdAt=null）。 */
export function normalizeRule(rule) {
  return {
    id: rule.id,
    project: rule.project,
    name: rule.name,
    metricPath: rule.metricPath ?? rule.metric_path,
    operator: rule.operator,
    threshold: rule.threshold,
    severity: rule.severity ?? 'error',
    enabled: rule.enabled !== false,
    createdAt: rule.createdAt ?? rule.created_at ?? null,
  }
}

/** 把门禁报告渲染成 Markdown（控制台/MCP 共用）。 */
export function renderGateMarkdown(report) {
  const head = [
    `# 回归门禁：${report.project || '(未指定项目)'}`,
    '',
    `- 规则 ${report.rules.length} 条（启用 ${report.rules.filter((r) => r.enabled !== false).length}）`,
    `- 最新一轮：${report.latestOverall}；通过率 ${(report.passRate * 100).toFixed(2)}%（${report.missions.filter((m) => m.overall === 'pass').length}/${report.missions.length}）`,
  ]
  if (!report.missions.length) return [...head, '', '（该项目还没有带结构化回执的派单）'].join('\n')
  const rows = report.missions.slice(0, 20).map((mission) => {
    const failed = mission.cells.filter((cell) => cell.passed === false)
    const detail = failed.length
      ? failed.slice(0, 3).map((cell) => `\`${cell.message}\``).join('；')
      : '—'
    return `| ${mission.missionId} | ${mission.overall} | ${mission.passedCount}/${mission.passedCount + mission.failedCount}/${mission.missingCount} | ${detail} |`
  })
  return [
    ...head,
    '',
    '| 轮次 | 结论 | 通过/失败/缺失 | 失败详情 |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n')
}
