// 静态预览生成器：用真实组件 + 合成数据渲染出 docs/preview/panel-preview.html，
// 再由浏览器截图成 PNG。视图代码与运行时是同一份（src/client.js），
// 只有数据是合成的；外壳（左导航/标题栏）在这一页里示意性绘制。
//
//   node tests/preview.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadClientModule, render, toHtml } from './helpers/client-harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..')
const harness = await loadClientModule()
const V = harness.module.views
const VIEWS = harness.module.VIEWS

const summary = {
  tasks: { total: 12, byStatus: { succeeded: 9, failed: 1, running: 2 } },
  projects: [
    { project: 'demo', count: 8, lastAt: '2026-12-07T10:42:10.000Z' },
    { project: 'belly-bench', count: 4, lastAt: '2026-12-06T22:10:00.000Z' },
  ],
  rules: 3,
  recent: [
    { taskId: 'bd-000tq1a-91c4de', title: '第 4 轮：带宽参数扫描', status: 'succeeded', project: 'demo', at: '2026-12-07T10:42:10.000Z' },
    { taskId: 'bd-000tq19-7b02aa', title: '第 3 轮：基线复跑', status: 'succeeded', project: 'demo', at: '2026-12-07T09:31:00.000Z' },
    { taskId: 'bd-000tq0z-2f11c8', title: '探针超时排查', status: 'failed', project: 'demo', at: '2026-12-07T08:58:00.000Z' },
    { taskId: 'bd-000tpzv-55ae10', title: '消融：去掉正则项', status: 'running', project: 'belly-bench', at: '2026-12-06T22:10:00.000Z' },
  ],
}

const access = {
  baseUrl: 'http://127.0.0.1:51688',
  health: {
    host: '127.0.0.1', port: 51688, dataDir: 'D:\\work\\dsh-bridgedeck', sandboxDir: 'D:\\work\\dsh-bridgedeck\\sandbox',
    targetCwdAllowlist: ['D:\\work\\proj-a'], engines: { store: 'sqlite', fts: true, executor: 'dsh' },
  },
  config: {},
}

const diff = {
  tasks: [],
  left: 'bd-000tq19',
  right: 'bd-000tq1a',
  result: {
    leftId: 'bd-000tq19', rightId: 'bd-000tq1a',
    totalChanges: 4, addedCount: 1, removedCount: 0, changedCount: 3, numericChanges: 3,
    entries: [
      { path: 'headline.acc', kind: 'changed', left: 0.812, right: 0.834, numericDelta: 0.022, pctChange: 2.7094 },
      { path: 'headline.loss', kind: 'changed', left: 1.71, right: 1.62, numericDelta: -0.09, pctChange: -5.2632 },
      { path: 'headline.arms.K_seg', kind: 'changed', left: 0.71, right: 0.76, numericDelta: 0.05, pctChange: 7.0423 },
      { path: 'headline.notes', kind: 'added', left: null, right: 'warmup=200', numericDelta: null, pctChange: null },
    ],
    markdownDiffLines: [
      '--- bd-000tq19.reply.md', '+++ bd-000tq1a.reply.md', '@@ -1,4 +1,5 @@',
      ' # 第 3 轮：基线复跑', '-准确率 0.812 / 损失 1.71', '+准确率 0.834 / 损失 1.62',
      ' 片段 K_seg 0.71 → 0.76', '+warmup=200',
    ],
  },
}

const series = {
  metrics: [
    { path: 'headline.acc', points: 4 },
    { path: 'headline.loss', points: 4 },
    { path: 'headline.arms.K_seg', points: 3 },
  ],
  metricPath: 'headline.acc',
  current: {
    series: [
      { taskId: 'bd-…tq19', timestamp: '2026-12-07T09:31:00Z', value: 0.812 },
      { taskId: 'bd-…tq1a', timestamp: '2026-12-07T10:42:10Z', value: 0.834 },
      { taskId: 'bd-…tq0z', timestamp: '2026-12-07T08:58:00Z', value: 0.701 },
      { taskId: 'bd-…tqw2', timestamp: '2026-12-07T11:20:00Z', value: 0.809 },
    ],
    stats: { count: 4, first: 0.812, last: 0.809, delta: -0.003, pctChange: -0.3695, median: 0.8045, mad: 0.0045 },
    anomalies: {
      threshold: 3.5,
      anomalies: [{ taskId: 'bd-…tq0z', value: 0.701, z: -23.0, direction: 'down', severity: 'error' }],
    },
  },
}

const gate = {
  projects: [{ project: 'demo', count: 8 }],
  project: 'demo',
  report: {
    project: 'demo',
    rules: [
      { id: 'r-acc', name: '准确率门槛', metricPath: 'headline.acc', operator: '>=', threshold: 0.8, severity: 'error', enabled: true },
      { id: 'r-loss', name: '损失不升高', metricPath: 'headline.loss', operator: '<=', threshold: 2, severity: 'warning', enabled: true },
      { id: 'r-old', name: '旧版 0.85 门槛', metricPath: 'headline.acc', operator: '>=', threshold: 0.85, severity: 'error', enabled: false },
    ],
    missions: [
      { missionId: 'bd-…tqw2', overall: 'pass', passedCount: 2, failedCount: 0, missingCount: 0, cells: [] },
      { missionId: 'bd-…tq1a', overall: 'pass', passedCount: 2, failedCount: 0, missingCount: 0, cells: [] },
      {
        missionId: 'bd-…tq0z', overall: 'fail', passedCount: 1, failedCount: 1, missingCount: 0,
        cells: [{ ruleId: 'r-acc', passed: false, actual: 0.701, message: 'headline.acc = 0.701 violates >= 0.8' }],
      },
    ],
    passRate: 0.6667,
    latestOverall: 'pass',
  },
  onPick: () => {},
  onSave: async () => {},
  onDelete: () => {},
}

const lineage = {
  graph: {
    nodes: [
      { id: 'bd-…tq19', kind: 'task' }, { id: 'bd-…tq1a', kind: 'task' }, { id: 'bd-…tqw2', kind: 'task' },
      { id: 'artifact:out/report.md', kind: 'artifact' }, { id: 'artifact:out/table.csv', kind: 'artifact' },
    ],
    edges: [
      { source: 'bd-…tq19', target: 'bd-…tq1a', kind: 'round-chain' },
      { source: 'bd-…tq1a', target: 'bd-…tqw2', kind: 'round-chain' },
      { source: 'bd-…tq19', target: 'artifact:out/report.md', kind: 'artifact' },
      { source: 'bd-…tq1a', target: 'artifact:out/report.md', kind: 'artifact' },
      { source: 'bd-…tqw2', target: 'artifact:out/report.md', kind: 'artifact' },
    ],
    hubs: [
      { path: 'out/report.md', tasks: ['bd-…tq19', 'bd-…tq1a', 'bd-…tqw2'], weight: 3 },
      { path: 'out/table.csv', tasks: ['bd-…tq19', 'bd-…tqw2'], weight: 2 },
    ],
    radar: [{
      metricPath: 'headline.acc', median: 0.8045, mad: 0.0045,
      anomalies: [{ taskId: 'bd-…tq0z', value: 0.701, z: -23.0, direction: 'down', severity: 'error' }],
    }],
    summary: { tasks: 3, artifacts: 2, sharedArtifacts: 2, anomalies: 1 },
  },
}

const search = {
  q: '门禁',
  results: [
    { taskId: 'bd-000tq1a-91c4de', title: '第 4 轮：带宽参数扫描', status: 'succeeded', project: 'demo', createdAt: '2026-12-07T10:42:10.000Z' },
    { taskId: 'bd-000tq19-7b02aa', title: '第 3 轮：基线复跑', status: 'succeeded', project: 'demo', createdAt: '2026-12-07T09:31:00.000Z' },
  ],
}

const SECTIONS = [
  { id: 'overview', title: '① 任务总览', caption: '任务量、状态分布、最近派单与项目分布', data: summary },
  { id: 'access', title: '② 接入指引', caption: '服务地址/数据目录/白名单 + 可一键复制的 MCP 与 curl 模板（页面只读，派单走 51688）', data: access },
  { id: 'diff', title: '③ 两轮 Diff', caption: '结构化差异（含数值 Δ 与百分比）+ Markdown unified diff', data: diff },
  { id: 'series', title: '④ 指标演化', caption: '跨轮序列、中位数/MAD、稳健 z 异常点', data: series },
  { id: 'gate', title: '⑤ 回归门禁', caption: '规则 × 最近 N 轮的矩阵，含通过率与失败详情', data: gate },
  { id: 'lineage', title: '⑥ 血缘与雷达', caption: '任务级血缘：父任务 / 轮次链 / 共享产物热点 + 指标异常', data: lineage },
  { id: 'search', title: '⑦ 全文检索', caption: 'FTS5 命中标题、正文与回执', data: search },
]

const VIEW_MAP = {
  overview: V.OverviewView, access: V.AccessView, diff: V.DiffView, series: V.SeriesView,
  gate: V.GateView, lineage: V.LineageView, search: V.SearchView,
}

const blocks = SECTIONS.map((section) => {
  const html = toHtml(render(VIEW_MAP[section.id]({ data: section.data, error: null })))
  return `
  <section class="shot">
    <div class="shot-head"><h2>${section.title}</h2><span>${section.caption}</span></div>
    <div class="shot-body">${html}</div>
  </section>`
}).join('')

const nav = VIEWS.map((view, index) => `<div class="nav-item${index === 0 ? ' active' : ''}">${view.label}</div>`).join('')

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>BridgeDeck 控制台 · 静态预览</title>
<style>
  :root { --dsh-content-font-size: 13px; }
  body { margin: 0; background: #f2f4f7; font: 13px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; color: #181c20; -webkit-font-smoothing: antialiased; }
  .page { max-width: 1160px; margin: 0 auto; padding: 24px 22px 44px; }
  .hero { display: flex; align-items: flex-end; justify-content: space-between; margin-bottom: 16px; }
  .hero h1 { font-size: 18px; font-weight: 600; letter-spacing: -0.01em; margin: 0 0 4px; }
  .hero p { margin: 0; color: #59636e; font-size: 12.5px; }
  .tag { font-size: 11.5px; color: #59636e; border: 1px solid #e2e6eb; background: #fff; border-radius: 999px; padding: 3px 11px; }
  .app { display: flex; flex-direction: column; background: #fff; border: 1px solid #e5e8ec; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 16px rgba(24, 28, 32, .05); }
  .topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; border-bottom: 1px solid #eaecef; padding: 10px 24px; background: #f6f8fa; }
  .topbar-left { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
  .nav-title { font-size: 13.5px; font-weight: 600; color: #181c20; }
  .nav { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
  .nav-item { display: inline-flex; align-items: center; gap: 6px; padding: 6px 11px; border-radius: 7px; color: #59636e; font-size: 12.5px; }
  .nav-item.active { background: #ffffff; color: #181c20; font-weight: 600; box-shadow: 0 1px 2px rgba(24, 28, 32, .06); }
  .nav-item.active::before { content: ""; width: 5px; height: 5px; border-radius: 99px; background: #2563eb; display: inline-block; }
  .nav-foot { font-size: 12px; color: #818b98; }
  .content { flex: 1; min-width: 0; padding: 22px 28px 32px; background: #ffffff; }
  .shot { border-bottom: 1px solid #f0f2f5; padding: 10px 0 24px; margin-bottom: 10px; }
  .shot:last-child { border-bottom: 0; margin-bottom: 0; }
  .shot-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin: 0 0 12px; }
  .shot-head h2 { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; margin: 0; }
  .shot-head span { font-size: 12px; color: #818b98; }
  .shot-body { background: #fff; }
  .foot { margin-top: 16px; color: #818b98; font-size: 12px; }
</style></head>
<body><div class="page">
  <div class="hero">
    <div><h1>BridgeDeck 控制台</h1>
      <p>DSH 插件 dsh-bridgedeck · main 独占全屏面板 · 全部视图由 src/client.js 真实组件渲染，数据为合成样例</p></div>
    <div class="tag">静态预览 · 非装机截图</div>
  </div>
  <div class="app">
    <div class="topbar"><div class="topbar-left"><div class="nav-title">BridgeDeck</div><div class="nav">${nav}</div></div><div class="nav-foot">刷新</div></div>
    <div class="content">${blocks}</div>
  </div>
  <p class="foot">生成：<code>node tests/preview.mjs</code> · 真实运行时一个视图占满内容区，这里为了截图把 7 个视图顺序平铺。</p>
</div></body></html>`

const out = path.join(repo, 'docs', 'preview', 'panel-preview.html')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, html, 'utf8')
console.log(`wrote ${out} (${html.length} bytes)`)
harness.restore()
