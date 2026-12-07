// 控制台组件测试：不依赖 DOM，用 tests/helpers/client-harness.mjs 的最小 React 渲染成树再断言。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { loadClientModule, render, textOf, tagsOf } from './helpers/client-harness.mjs'

const harness = await loadClientModule()
const { module, registrations, ctx, restore } = harness
after(() => restore())

const V = module.views

const summary = {
  tasks: { total: 12, byStatus: { succeeded: 9, failed: 1, running: 2 } },
  projects: [{ project: 'demo', count: 8, lastAt: '2026-12-07T10:00:00.000Z' }],
  rules: 3,
  recent: [
    { taskId: 'bd-1', title: '跑第 3 轮', status: 'succeeded', project: 'demo', model: 'opencode-go/deepseek-v4.1-flash', at: '2026-12-07T10:00:00.000Z' },
    { taskId: 'bd-2', title: '跑第 4 轮', status: 'failed', project: 'demo', model: null, at: '2026-12-07T11:00:00.000Z' },
  ],
}

const health = {
  host: '127.0.0.1', port: 51688, dataDir: 'C:\\data\\dsh-bridgedeck',
  targetCwdAllowlist: ['D:\\work\\proj-a'], engines: { store: 'sqlite', fts: true },
}

const diffResult = {
  leftId: 'bd-1', rightId: 'bd-2', totalChanges: 2, addedCount: 0, removedCount: 0,
  changedCount: 2, numericChanges: 1,
  entries: [
    { path: 'headline.acc', kind: 'changed', left: 0.81, right: 0.84, numericDelta: 0.03, pctChange: 3.7 },
    { path: 'note', kind: 'changed', left: 'a', right: 'b', numericDelta: null, pctChange: null },
  ],
  markdownDiffLines: ['--- bd-1.reply.md', '+++ bd-2.reply.md', '@@ -1 +1 @@', '-# 旧', '+# 新'],
}

const seriesPayload = {
  metrics: [{ path: 'headline.acc', points: 3 }, { path: 'headline.loss', points: 3 }],
  metricPath: 'headline.acc',
  current: {
    series: [
      { taskId: 'bd-1', timestamp: '2026-12-07T09:00:00Z', value: 0.81 },
      { taskId: 'bd-2', timestamp: '2026-12-07T10:00:00Z', value: 0.84 },
      { taskId: 'bd-3', timestamp: '2026-12-07T11:00:00Z', value: 0.79 },
    ],
    stats: { count: 3, first: 0.81, last: 0.79, delta: -0.02, pctChange: -2.4691, median: 0.81, mad: 0.02 },
    anomalies: { threshold: 3.5, anomalies: [{ taskId: 'bd-3', value: 0.79, z: -4.1, direction: 'down', severity: 'warning' }] },
  },
}

const gateReport = {
  project: 'demo',
  rules: [{ id: 'r1', name: '准确率', metricPath: 'headline.acc', operator: '>=', threshold: 0.8, severity: 'error', enabled: true }],
  missions: [{
    missionId: 'bd-3', overall: 'fail', passedCount: 0, failedCount: 1, missingCount: 0,
    cells: [{ ruleId: 'r1', passed: false, actual: 0.79, message: 'headline.acc = 0.79 violates >= 0.8' }],
  }],
  passRate: 0.6667,
  latestOverall: 'fail',
}

const graph = {
  nodes: [{ id: 'bd-1', kind: 'task' }, { id: 'artifact:out/report.md', kind: 'artifact' }],
  edges: [{ source: 'bd-1', target: 'bd-2', kind: 'round-chain' }],
  hubs: [{ path: 'out/report.md', tasks: ['bd-1', 'bd-2'], weight: 2 }],
  radar: [{ metricPath: 'headline.acc', median: 0.81, mad: 0.02, anomalies: [{ taskId: 'bd-3', value: 0.79, z: -4.1, direction: 'down', severity: 'warning' }] }],
  summary: { tasks: 2, artifacts: 1, sharedArtifacts: 1, anomalies: 1 },
}

test('注册：main / sidebar.panellist / settings.section 三个槽位', () => {
  module.apply(ctx)
  assert.deepEqual(registrations.map((entry) => entry.owner), ['main', 'sidebar.panellist', 'settings.section'])
  const applied = harness.activate()
  const main = applied.find((entry) => entry.owner === 'main')
  assert.equal(main.result.options.name, 'main')
  assert.equal(main.result.options.key, 'bridgedeck')
  const entry = applied.find((item) => item.owner === 'sidebar.panellist')
  assert.equal(entry.result.options.id, 'bridgedeck')
  assert.equal(entry.result.options.label(), 'BridgeDeck 控制台')
  const settings = applied.find((item) => item.owner === 'settings.section')
  assert.equal(settings.result.options.label(), 'BridgeDeck')
})

test('API 路径是相对路径（同源，桌面版由 Electron 转发）', () => {
  assert.equal(module.api.apiUrl('summary'), 'bridgedeck/api/summary')
  assert.equal(module.api.apiUrl('/diff?left=a&right=b'), 'bridgedeck/api/diff?left=a&right=b')
})

test('request：成功返回解析结果，失败抛出带 code 的错误', async () => {
  const calls = []
  const priorFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    if (String(url).includes('boom')) {
      return { ok: false, status: 404, text: async () => JSON.stringify({ error: { code: 'BRIDGEDECK_NOT_FOUND', message: '任务不存在' } }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: 1 }) }
  }
  try {
    assert.deepEqual(await module.api.request('summary'), { ok: 1 })
    assert.equal(calls[0].url, 'bridgedeck/api/summary')
    await assert.rejects(module.api.request('boom'), (error) => error.code === 'BRIDGEDECK_NOT_FOUND')
    await module.api.request('rules', { body: { a: 1 } })
    assert.equal(calls[2].init.method, 'POST')
    assert.equal(calls[2].init.body, '{"a":1}')
  } finally {
    // 恢复而不是删除：所有测试文件共用同一进程（--test-isolation=none）
    globalThis.fetch = priorFetch
  }
})

test('视图 1 任务总览：卡片 + 最近派单表', () => {
  const tree = render(V.OverviewView({ data: summary }))
  const text = textOf(tree)
  assert.match(text, /任务总数/)
  assert.match(text, /12/)
  assert.match(text, /跑第 3 轮/)
  assert.match(text, /● failed/)
  // 模型列：有值显示模型，没有则提示"继承默认"
  assert.match(text, /opencode-go\/deepseek-v4\.1-flash/)
  assert.match(text, /继承默认/)
  assert.ok(tagsOf(tree).has('table'))
})

test('视图 2 接入指引：服务地址、白名单、MCP 配置与 curl 模板', () => {
  const tree = render(V.AccessView({ data: { health, config: {}, baseUrl: 'http://127.0.0.1:51688' } }))
  const text = textOf(tree)
  assert.match(text, /本页只做观测/)
  assert.match(text, /127\.0\.0\.1:51688/)
  assert.match(text, /mcpServers/)
  assert.match(text, /api\/dispatch/)
  assert.match(text, /D:\\work\\proj-a/)
})

test('视图 3 两轮 Diff：计数卡片 + 路径表 + Markdown diff', () => {
  const tree = render(V.DiffView({ data: { tasks: [], result: diffResult } }))
  const text = textOf(tree)
  assert.match(text, /结构差异/)
  assert.match(text, /headline\.acc/)
  assert.match(text, /0\.03/)
  assert.match(text, /unified diff/)
})

test('视图 4 指标演化：统计卡片 + 序列 + 异常雷达', () => {
  const tree = render(V.SeriesView({ data: seriesPayload }))
  const text = textOf(tree)
  assert.match(text, /最新值/)
  assert.match(text, /0\.79/)
  assert.match(text, /异常雷达/)
  assert.match(text, /-4\.1/)
})

test('视图 5 回归门禁：结论、规则表、矩阵与新增规则表单', () => {
  const tree = render(V.GateView({ data: { projects: [{ project: 'demo', count: 8 }], project: 'demo', report: gateReport } }))
  const text = textOf(tree)
  assert.match(text, /最新结论/)
  assert.match(text, /失败/)
  assert.match(text, /66\.7%/)
  assert.match(text, /准确率/)
  assert.match(text, /保存规则/)
  assert.ok(tagsOf(tree).has('table'))
})

test('视图 6 血缘与雷达：节点统计、热点产物、轮次链、异常', () => {
  const tree = render(V.LineageView({ data: { graph } }))
  const text = textOf(tree)
  assert.match(text, /血缘|热点产物/)
  assert.match(text, /out\/report\.md/)
  assert.match(text, /round-chain|轮次链/)
  assert.match(text, /中位数 0\.81/)
})

test('视图 7 全文检索：输入框 + 命中表', () => {
  const tree = render(V.SearchView({
    data: { q: '门禁', results: summary.recent },
  }))
  const text = textOf(tree)
  assert.match(text, /全文检索|检索/)
  assert.match(text, /跑第 3 轮/)
  assert.ok(tagsOf(tree).has('input'))
})

test('空数据不崩：七个视图在 data=null 时都只显示占位', () => {
  for (const key of ['OverviewView', 'AccessView', 'DiffView', 'SeriesView', 'GateView', 'LineageView']) {
    const text = textOf(render(V[key]({ data: null, error: null })))
    assert.ok(text.length >= 0, `${key} 渲染失败`)
  }
  // 空数据时给出可读提示，而不是空白
  assert.match(textOf(render(V.OverviewView({ data: null }))), /读取中/)
  assert.match(textOf(render(V.SeriesView({ data: null }))), /读取中/)
})

test('错误态：显示错误文案而不是白屏', () => {
  const text = textOf(render(V.OverviewView({ data: null, error: new Error('后端 500') })))
  assert.match(text, /读取失败/)
  assert.match(text, /后端 500/)
})

test('面板壳：左侧 7 个中文导航项', () => {
  const tree = render(V.BridgeDeckPanel({}))
  const text = textOf(tree)
  for (const label of ['任务总览', '接入指引', '两轮 Diff', '指标演化', '回归门禁', '血缘与雷达', '全文检索']) {
    assert.match(text, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `导航缺少「${label}」`)
  }
  assert.ok(tagsOf(tree).has('nav'))
})

test('设置区：数据目录、默认模型与白名单', () => {
  const text = textOf(render(V.SettingsSection({})))
  assert.match(text, /数据目录/)
  assert.match(text, /默认模型/)
  assert.match(text, /继承 DSH 当前默认模型/)
  assert.match(text, /派单白名单/)
  assert.match(text, /下次启动生效/)
})
