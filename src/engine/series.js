// 指标演化 + 异常雷达。
//
// 说明：Python 版的异常雷达依赖 `core/lineage.py` 里基于分位数的实现（还依赖任务产物索引）。
// 这里给的是**自洽的健壮统计**定义（中位数 + MAD 的稳健 z 分数），并在 Markdown 里写清口径，
// 不假装与原版逐行等价；等价对照测试只覆盖 Diff 与门禁（见 docs/P2-ACCEPTANCE.md）。
import { resolveMetricPath } from './gate.js'

/** 从任务列表里抽出某个数值指标的时间序列（缺值跳过，保持时间顺序）。 */
export function extractSeries(tasks, metricPath, { ascending = true } = {}) {
  const points = []
  for (const task of tasks) {
    if (!task || task.resultJson == null) continue
    const { found, value } = resolveMetricPath(task.resultJson, metricPath)
    if (!found || typeof value !== 'number' || !Number.isFinite(value)) continue
    points.push({
      taskId: task.id,
      timestamp: task.timestamp ?? task.endedAt ?? task.createdAt ?? null,
      value,
      title: task.title ?? null,
    })
  }
  // 输入约定为时间倒序（最新在前）
  const ordered = ascending ? [...points].reverse() : points
  return ordered
}

export function median(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** 序列统计：涨跌、均值、中位数、MAD、稳健 z 分数。 */
export function seriesStats(values) {
  const finite = values.filter((value) => typeof value === 'number' && Number.isFinite(value))
  if (!finite.length) {
    return { count: 0, min: null, max: null, mean: null, median: null, mad: null, last: null, first: null, delta: null, pctChange: null }
  }
  const med = median(finite)
  const deviations = finite.map((value) => Math.abs(value - med))
  const madRaw = median(deviations)
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length
  const first = finite[0]
  const last = finite[finite.length - 1]
  const delta = last - first
  return {
    count: finite.length,
    min: Math.min(...finite),
    max: Math.max(...finite),
    mean: round(mean, 6),
    median: round(med, 6),
    mad: round(madRaw, 6),
    first,
    last,
    delta: round(delta, 8),
    pctChange: first !== 0 ? round((delta / Math.abs(first)) * 100, 4) : null,
  }
}

/** 稳健 z 分数（1.4826 * MAD 作尺度）；MAD 为 0 时退回"是否偏离中位数"的粗判。 */
export function robustZ(value, med, mad) {
  if (med === null || med === undefined) return null
  const scale = 1.4826 * (mad ?? 0)
  if (!scale) return value === med ? 0 : (value > med ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY)
  return (value - med) / scale
}

/**
 * 异常点检测。
 * @param {Array<{taskId:string,value:number,timestamp?:string|null}>} series
 * @param {{threshold?:number}} options 默认 |z| >= 3.5 记异常（与科学计量的常用阈值一致）
 */
export function detectAnomalies(series, { threshold = 3.5 } = {}) {
  const values = series.map((point) => point.value)
  const med = median(values)
  const mad = median(values.map((value) => Math.abs(value - med)))
  const anomalies = []
  for (const point of series) {
    const z = robustZ(point.value, med, mad)
    if (z === null) continue
    const magnitude = Number.isFinite(z) ? Math.abs(z) : Number.POSITIVE_INFINITY
    if (magnitude < threshold) continue
    anomalies.push({
      taskId: point.taskId,
      timestamp: point.timestamp ?? null,
      value: point.value,
      median: med,
      mad,
      z: Number.isFinite(z) ? round(z, 4) : z,
      severity: magnitude >= threshold * 2 ? 'error' : 'warning',
      direction: point.value > med ? 'up' : 'down',
    })
  }
  return { median: med, mad, threshold, anomalies }
}

/** 递归收集 resultJson 里的数值指标路径（最多 maxPaths 条，跳过 artifacts 之类的字符串数组）。 */
export function numericMetricPaths(data, { maxPaths = 200, maxDepth = 6 } = {}) {
  const paths = []
  const walk = (node, prefix, depth) => {
    if (paths.length >= maxPaths || depth > maxDepth) return
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      // 只对数字数组建路径；对象数组容易把"每轮结果"误当指标
      if (node.length && node.every((item) => typeof item === 'number')) paths.push(prefix)
      return
    }
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key
      if (/__/.test(key)) continue
      if (typeof value === 'number' && Number.isFinite(value)) paths.push(path)
      else if (value && typeof value === 'object') walk(value, path, depth + 1)
    }
  }
  walk(data, '', 0)
  return paths
}

export function renderSeriesMarkdown({ metricPath, series, stats, anomalies }) {
  const head = [
    `# 指标演化：\`${metricPath}\``,
    '',
    stats.count
      ? `- 样本 ${stats.count} 点；首值 ${stats.first} → 末值 ${stats.last}（Δ ${stats.delta}${stats.pctChange === null ? '' : `，${stats.pctChange}%`}）`
      : '- 没有可用样本（该指标在所有轮次里都缺失）',
    stats.count ? `- 中位数 ${stats.median}，MAD ${stats.mad}，范围 [${stats.min}, ${stats.max}]` : '',
  ].filter(Boolean)
  const rows = series.slice(-20).map((point) => `| ${point.taskId} | ${point.timestamp ?? '—'} | ${point.value} |`)
  const anomalyLines = anomalies.anomalies.length
    ? ['', `## 异常雷达（|稳健 z| ≥ ${anomalies.threshold}）`, '',
      ...anomalies.anomalies.map((item) => `- ${item.taskId}：${item.value}（中位数 ${item.median}，z=${item.z}，${item.direction === 'up' ? '偏高' : '偏低'}，${item.severity}）`)]
    : ['', '## 异常雷达', '', '（本序列没有超过阈值的点）']
  return [
    ...head,
    '',
    '| 轮次 | 时间 | 值 |',
    '| --- | --- | --- |',
    ...(rows.length ? rows : ['| — | — | — |']),
    ...anomalyLines,
  ].join('\n')
}

function round(value, digits) {
  if (!Number.isFinite(value)) return value
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
