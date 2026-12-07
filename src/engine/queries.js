// 操作层：MCP 工具、HTTP 降级接口、控制台 UI 共用同一套实现（避免两套逻辑各自漂移）。
// 只读查询 + 规则 CRUD；派单/取消仍走 runner。
import { diffMissions, renderDiffMarkdown } from './diff.js'
import { evaluateProject, normalizeRule, renderGateMarkdown, checkRuleUsable, SEVERITIES, OPERATORS } from './gate.js'
import { buildLineage, renderLineageMarkdown } from './lineage.js'
import { detectAnomalies, extractSeries, numericMetricPaths, renderSeriesMarkdown, seriesStats } from './series.js'

/** 任务视图 → 引擎用的扁平结构。resultJson 可能是库里存的字符串，这里统一解析成对象。 */
export function toEngineTask(task) {
  if (!task) return null
  return {
    id: task.id ?? task.taskId,
    title: task.title ?? null,
    status: task.status ?? null,
    project: task.project ?? null,
    parentTaskId: task.parentTaskId ?? null,
    model: task.model ?? null,
    resultJson: parseJsonish(task.resultJson),
    resultMarkdown: task.resultMd ?? task.resultMarkdown ?? null,
    createdAt: task.createdAt ?? null,
    endedAt: task.endedAt ?? null,
    timestamp: task.endedAt ?? task.createdAt ?? null,
  }
}

function parseJsonish(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    try { return JSON.parse(value) } catch { return null }
  }
  return value
}

export function createQueries({ store, runner, listModels = null, resolveModel = null } = {}) {
  if (!store) throw new Error('createQueries: 缺少 store')

  const taskView = (id) => (runner ? runner.status(id) : toEngineTask(store.getTask(id)))
  const tasksOf = ({ project = null, limit = 50 } = {}) => (
    project ? store.listTasksByProject(project, { limit }) : store.listTasks({ limit })
  ).map((task) => toEngineTask(task))

  return {
    taskView,
    tasksOf,

    /** 宿主可用模型清单（控制台下拉框 / GET /api/models）。 */
    listModels() {
      if (typeof listModels !== 'function') {
        return { available: false, default: null, defaultRef: '', groups: [], reason: '当前运行环境没有宿主模型服务（ctx.llm）' }
      }
      return listModels()
    },

    /** 按优先级解析本次派单的模型（requested > defaultModel > DSH 默认）。 */
    resolveModel(requested) {
      if (typeof resolveModel !== 'function') {
        throw Object.assign(new Error('当前运行环境没有模型解析器'), { code: 'BRIDGEDECK_NO_MODEL' })
      }
      return resolveModel(requested)
    },

    summary() {
      const tasks = store.listTasks({ limit: 500 }).map(toEngineTask)
      const byStatus = {}
      for (const task of tasks) byStatus[task.status] = (byStatus[task.status] ?? 0) + 1
      const projects = store.listProjects()
      return {
        tasks: { total: tasks.length, byStatus },
        projects,
        rules: store.listRules().length,
        recent: tasks.slice(0, 10).map((task) => ({
          taskId: task.id, title: task.title, status: task.status, project: task.project,
          model: task.model ?? null, at: task.timestamp,
        })),
        runner: runner ? runner.stats : null,
      }
    },

    listTasks({ limit = 50, status = null, project = null } = {}) {
      const views = project
        ? store.listTasksByProject(project, { limit }).map(toView)
        : store.listTasks({ limit }).map(toView)
      return status ? views.filter((task) => task.status === status) : views
    },

    search(q, limit = 20) {
      return store.search(q, limit).map(toView)
    },

    projects() {
      return store.listProjects()
    },

    diff(leftId, rightId, { maxEntries } = {}) {
      const left = toEngineTask(store.getTask(leftId))
      const right = toEngineTask(store.getTask(rightId))
      if (!left) throw Object.assign(new Error(`任务不存在：${leftId}`), { code: 'BRIDGEDECK_NOT_FOUND' })
      if (!right) throw Object.assign(new Error(`任务不存在：${rightId}`), { code: 'BRIDGEDECK_NOT_FOUND' })
      const result = diffMissions(left, right, maxEntries ? { maxEntries } : {})
      return { ...result, markdown: renderDiffMarkdown(result) }
    },

    listRules(project = null) {
      return store.listRules(project)
    },

    saveRule(input) {
      const rule = normalizeRule({
        id: input.id || `rule-${Date.now().toString(36)}`,
        project: input.project,
        name: input.name,
        metricPath: input.metric_path ?? input.metricPath,
        operator: input.operator,
        threshold: input.threshold,
        severity: input.severity ?? 'error',
        enabled: input.enabled !== false,
      })
      checkRuleUsable(rule)
      return store.saveRule(rule)
    },

    deleteRule(id) {
      return store.deleteRule(id)
    },

    checkRules({ project = '', limit = 20 } = {}) {
      const tasks = store.listTasksByProject(project, { limit, onlyWithResult: true }).map(toEngineTask)
      const report = evaluateProject({ tasks, rules: store.listRules(project), project, limit })
      return { ...report, markdown: renderGateMarkdown(report) }
    },

    series({ metricPath, project = '', limit = 100 } = {}) {
      if (!metricPath) throw Object.assign(new Error('metric_path 必填'), { code: 'BRIDGEDECK_BAD_INPUT' })
      const tasks = store.listTasksByProject(project, { limit }).map(toEngineTask)
      const series = extractSeries(tasks, metricPath, { ascending: true })
      const stats = seriesStats(series.map((point) => point.value))
      const anomalies = detectAnomalies(series)
      return {
        metricPath,
        project,
        series,
        stats,
        anomalies,
        markdown: renderSeriesMarkdown({ metricPath, series, stats, anomalies }),
      }
    },

    /** 该项目里出现过 ≥3 次的数值指标路径（给 UI 的指标下拉框用）。 */
    metricPaths({ project = '', limit = 100 } = {}) {
      const tasks = store.listTasksByProject(project, { limit }).map(toEngineTask)
      const counts = new Map()
      for (const task of tasks) {
        if (task.resultJson == null) continue
        for (const path of numericMetricPaths(task.resultJson)) counts.set(path, (counts.get(path) ?? 0) + 1)
      }
      return [...counts.entries()]
        .filter(([, count]) => count >= 3)
        .sort((a, b) => b[1] - a[1])
        .map(([path, points]) => ({ path, points }))
    },

    lineage({ project = '', limit = 200 } = {}) {
      const tasks = tasksOf({ project: project || null, limit }).map(toEngineTask)
      const scoped = project ? tasks.filter((task) => String(task.project ?? '').toLowerCase() === project.toLowerCase()) : tasks
      const graph = buildLineage({ tasks: scoped })
      return { ...graph, markdown: renderLineageMarkdown(graph) }
    },

    /** 指标演化的多指标总览（控制台"指标演化"页顶部的卡片）。 */
    seriesOverview({ project = '', limit = 100 } = {}) {
      return this.metricPaths({ project, limit }).slice(0, 12).map(({ path }) => {
        const out = this.series({ metricPath: path, project, limit })
        return {
          path,
          points: out.series.length,
          stats: out.stats,
          anomalies: out.anomalies.anomalies.length,
        }
      })
    },

    constants() {
      return { operators: OPERATORS, severities: SEVERITIES }
    },
  }
}

function toView(task) {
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

function safeParse(text) {
  try { return JSON.parse(text) } catch { return null }
}
