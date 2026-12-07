// 血缘图谱 + 异常雷达（任务级）。
//
// 口径（写在输出里，避免读者误以为这是产物级血缘）：
//   * 节点 = 一次派单（任务）；边 = ①显式父任务 ②同一项目内的"轮次链" ③共享产物路径。
//   * 产物路径来自回执 JSON 里的 `artifacts: string[]`（约定字段），没有就不画产物边。
//   * 异常雷达对回执里的**数值指标**逐条做稳健 z 检测（见 engine/series.js）。
// 与原 Python 版的关系：图模型是重写的（原版围绕 codex-bridge 的任务目录扫描），
// 只保留"轮次链 + 共享产物 + 指标异常"这三类可解释的结构；不做逐行等价承诺。
import { detectAnomalies, numericMetricPaths, extractSeries, median } from './series.js'

export function buildLineage({ tasks = [], maxMetricPaths = 12, anomalyThreshold = 3.5 } = {}) {
  const nodes = []
  const edges = []
  const artifactUses = new Map() // path → Set<taskId>
  const byId = new Map()

  const ordered = [...tasks].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))

  for (const task of ordered) {
    const node = {
      id: task.id,
      kind: 'task',
      label: task.title ?? task.id,
      project: task.project ?? null,
      status: task.status ?? null,
      createdAt: task.createdAt ?? null,
      round: ordered.filter((item) => (item.project ?? null) === (task.project ?? null)).indexOf(task) + 1,
    }
    nodes.push(node)
    byId.set(task.id, node)
  }

  // ① 显式父子关系
  for (const task of ordered) {
    if (task.parentTaskId && byId.has(task.parentTaskId)) {
      edges.push({ source: task.parentTaskId, target: task.id, kind: 'parent' })
    }
  }

  // ② 同项目轮次链（按时间相邻）
  const byProject = new Map()
  for (const task of ordered) {
    const key = task.project ?? ''
    if (!byProject.has(key)) byProject.set(key, [])
    byProject.get(key).push(task)
  }
  for (const [project, list] of byProject) {
    for (let index = 1; index < list.length; index++) {
      edges.push({ source: list[index - 1].id, target: list[index].id, kind: 'round-chain', project: project || null })
    }
  }

  // ③ 共享产物
  for (const task of ordered) {
    const artifacts = collectArtifacts(task.resultJson)
    for (const path of artifacts) {
      if (!artifactUses.has(path)) artifactUses.set(path, new Set())
      artifactUses.get(path).add(task.id)
    }
  }
  for (const [path, users] of artifactUses) {
    nodes.push({ id: `artifact:${path}`, kind: 'artifact', label: path, users: users.size })
    for (const taskId of users) edges.push({ source: taskId, target: `artifact:${path}`, kind: 'artifact' })
  }
  const hubs = [...artifactUses.entries()]
    .filter(([, users]) => users.size >= 2)
    .map(([path, users]) => ({ path, tasks: [...users], weight: users.size }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 20)

  // ④ 指标异常
  const metricPaths = new Map()
  for (const task of ordered) {
    if (task.resultJson == null) continue
    for (const path of numericMetricPaths(task.resultJson, { maxPaths: 200 })) {
      metricPaths.set(path, (metricPaths.get(path) ?? 0) + 1)
    }
  }
  const metrics = [...metricPaths.entries()]
    .filter(([, count]) => count >= 3) // 少于 3 点谈异常没有意义
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxMetricPaths)

  const radar = []
  for (const [metricPath] of metrics) {
    const series = extractSeries(ordered, metricPath, { ascending: true })
    if (series.length < 3) continue
    const found = detectAnomalies(series, { threshold: anomalyThreshold })
    if (!found.anomalies.length) continue
    radar.push({ metricPath, median: found.median, mad: found.mad, anomalies: found.anomalies })
  }

  return {
    nodes,
    edges,
    hubs,
    radar,
    metrics: metrics.map(([path, count]) => ({ path, points: count })),
    rounds: ordered.map((task) => ({ id: task.id, project: task.project ?? null, createdAt: task.createdAt ?? null })),
    summary: {
      tasks: ordered.length,
      artifacts: artifactUses.size,
      sharedArtifacts: hubs.length,
      anomalies: radar.reduce((sum, item) => sum + item.anomalies.length, 0),
      medianOfMedians: median(radar.map((item) => item.median)),
    },
  }
}

function collectArtifacts(resultJson) {
  if (resultJson === null || typeof resultJson !== 'object') return []
  const value = resultJson.artifacts
  if (!Array.isArray(value)) return []
  return value.filter((item) => typeof item === 'string' && item.trim()).slice(0, 200)
}

export function renderLineageMarkdown(graph) {
  const lines = [
    '# 血缘图谱',
    '',
    `- 任务节点 ${graph.summary.tasks} 个；产物 ${graph.summary.artifacts} 个（被 2 个以上任务共享的 ${graph.summary.sharedArtifacts} 个）`,
    `- 边 ${graph.edges.length} 条（父任务 / 轮次链 / 产物）`,
    `- 异常点 ${graph.summary.anomalies} 个（阈值 |稳健 z| ≥ 3.5）`,
  ]
  if (graph.hubs.length) {
    lines.push('', '## 热点产物', '', '| 产物 | 引用任务数 |', '| --- | --- |')
    for (const hub of graph.hubs) lines.push(`| \`${hub.path}\` | ${hub.weight} |`)
  }
  if (graph.radar.length) {
    lines.push('', '## 异常雷达', '')
    for (const item of graph.radar) {
      lines.push(`### \`${item.metricPath}\`（中位数 ${item.median}，MAD ${item.mad}）`)
      for (const anomaly of item.anomalies) {
        lines.push(`- ${anomaly.taskId}：${anomaly.value}（z=${anomaly.z}，${anomaly.direction === 'up' ? '偏高' : '偏低'}）`)
      }
      lines.push('')
    }
  } else {
    lines.push('', '（没有检测到异常点）')
  }
  return lines.join('\n')
}
