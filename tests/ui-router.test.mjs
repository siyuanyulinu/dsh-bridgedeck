import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRuntime } from '../src/runtime.js'
import { createMockExecutor } from '../src/runner/executor.js'

const silent = { warn() {}, info() {}, error() {} }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-ui-'))
let rt = null
let server = null
let base = ''

before(async () => {
  rt = createRuntime({
    executor: createMockExecutor({ delayMs: 1 }),
    config: { dataDir: path.join(root, 'data'), port: 0 },
    logger: silent,
    cwd: root,
    homeDir: path.join(root, 'home'),
  })
  await rt.start()
  // 直接往库里种几轮带结构化回执的任务（等价于真跑过的三轮实验）
  seed('t1', 'demo', 0.81, 1.9, ['out/report.md', 'out/table.csv'])
  seed('t2', 'demo', 0.84, 1.7, ['out/report.md'])
  seed('t3', 'demo', 0.79, 2.6, ['out/report.md'])
  seed('x1', 'other', 0.5, 3.0, [])

  server = http.createServer((req, res) => rt.uiRouter(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve))
  if (rt) await rt.stop()
})

function seed(id, project, acc, loss, artifacts) {
  const createdAt = new Date(Date.now() + Number(id.slice(1)) * 1000).toISOString()
  rt.store.createTask({
    id, title: `第 ${id} 轮`, prompt: `跑第 ${id} 轮`, status: 'succeeded',
    project, targetCwd: rt.cfg.sandboxDir, sessionId: `bd-${id}`, source: 'test', createdAt,
  })
  rt.store.updateTask(id, {
    endedAt: createdAt,
    resultMd: `# ${id}\n准确率 ${acc}`,
    resultJson: JSON.stringify({ headline: { acc, loss }, artifacts }),
  })
}

const get = async (p) => {
  const res = await fetch(`${base}${p}`)
  return { status: res.status, body: await res.json() }
}
const post = async (p, body) => {
  const res = await fetch(`${base}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
  })
  return { status: res.status, body: await res.json() }
}

test('health：报出数据目录、白名单与引擎', async () => {
  const { status, body } = await get('/bridgedeck/api/health')
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.dataDir, path.join(root, 'data'))
  assert.deepEqual(body.targetCwdAllowlist, [])
  assert.equal(body.engines.store, 'sqlite')
})

test('summary / projects / tasks', async () => {
  const summary = await get('/bridgedeck/api/summary')
  assert.equal(summary.body.tasks.total, 4)
  assert.equal(summary.body.projects.length, 2)
  const tasks = await get('/bridgedeck/api/tasks?limit=10')
  assert.equal(tasks.body.tasks.length, 4)
  const filtered = await get('/bridgedeck/api/tasks?project=demo')
  assert.equal(filtered.body.tasks.length, 3)
})

test('两轮 diff：结构与 Markdown 差异都在', async () => {
  const { status, body } = await get('/bridgedeck/api/diff?left=t1&right=t2')
  assert.equal(status, 200)
  assert.equal(body.numericChanges, 2)
  assert.ok(body.entries.some((entry) => entry.path === 'headline.acc' && entry.numericDelta > 0))
  assert.ok(body.markdownDiffLines.length > 0)
  assert.match(body.markdown, /两轮对比/)
})

test('规则 CRUD + 门禁矩阵', async () => {
  const created = await post('/bridgedeck/api/rules', {
    project: 'demo', name: '准确率', metric_path: 'headline.acc', operator: '>=', threshold: 0.8, severity: 'error',
  })
  assert.equal(created.status, 200)
  assert.equal(created.body.rule.metricPath, 'headline.acc')

  const gate = await get('/bridgedeck/api/gate?project=demo&limit=10')
  assert.equal(gate.status, 200)
  assert.equal(gate.body.rules.length, 1)
  assert.equal(gate.body.missions.length, 3)
  const overalls = gate.body.missions.map((mission) => mission.overall)
  // 时间倒序：t3（0.79，不达标）在最前
  assert.deepEqual(overalls, ['fail', 'pass', 'pass'])
  assert.equal(gate.body.latestOverall, 'fail')
  assert.ok(Math.abs(gate.body.passRate - 0.6667) < 1e-4)

  const deleted = await post('/bridgedeck/api/rules/delete', { id: created.body.rule.id })
  assert.equal(deleted.body.deleted, true)
  assert.equal((await get('/bridgedeck/api/rules?project=demo')).body.rules.length, 0)
})

test('指标演化：序列、统计与异常点', async () => {
  const { status, body } = await get('/bridgedeck/api/series?metric=headline.acc&project=demo')
  assert.equal(status, 200)
  assert.equal(body.series.length, 3)
  assert.equal(body.stats.last, 0.79)
  assert.ok(body.stats.delta < 0)
  assert.match(body.markdown, /指标演化/)
})

test('血缘：轮次链 + 产物热点', async () => {
  const { status, body } = await get('/bridgedeck/api/lineage?project=demo')
  assert.equal(status, 200)
  assert.equal(body.nodes.filter((node) => node.kind === 'task').length, 3)
  assert.ok(body.edges.some((edge) => edge.kind === 'round-chain'))
  assert.ok(body.hubs.some((hub) => hub.path === 'out/report.md' && hub.weight === 3))
})

test('检索：命中派单正文', async () => {
  const { body } = await get('/bridgedeck/api/search?q=跑第')
  assert.ok(body.tasks.length >= 3)
})

test('设置：敏感配置需 confirmNonce 确认，写入 settings.json 并回显「下次启动生效」', async () => {
  const dir = path.join(root, 'moved-data')
  const blocked = await post('/bridgedeck/api/config', {
    targetCwdAllowlist: [root], dataDir: dir,
  })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.body.error.code, 'BRIDGEDECK_CONFIRM_REQUIRED')

  const cfgRes = await get('/bridgedeck/api/config')
  assert.ok(cfgRes.body.confirmNonce)
  const { status, body } = await post('/bridgedeck/api/config/sensitive', {
    targetCwdAllowlist: [root], dataDir: dir, confirmNonce: cfgRes.body.confirmNonce,
  })
  assert.equal(status, 200)
  assert.equal(body.appliedAt, 'next-start')
  assert.ok(fs.existsSync(path.join(rt.cfg.dataDir, 'settings.json')))
  assert.ok(fs.existsSync(path.join(dir, 'settings.json')))
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))
  assert.deepEqual(saved.targetCwdAllowlist, [root])
})

test('GET /models：没有宿主模型服务时优雅降级', async () => {
  const { status, body } = await get('/bridgedeck/api/models')
  assert.equal(status, 200)
  assert.equal(body.available, false)
  assert.deepEqual(body.groups, [])
})

test('GET /models：有宿主服务时给出 provider 分组与默认项', async () => {
  const fakeCtx = {
    get(name) {
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'opencode-go' }, { id: 'deepseek' }],
          listModels: async (id) => (id === 'opencode-go' ? [{ id: 'deepseek-v4.1-flash', name: 'Flash' }] : [{ id: 'deepseek-chat' }]),
        }
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' }) }
      }
      return undefined
    },
  }
  const { createRuntime } = await import('../src/runtime.js')
  const { createMockExecutor } = await import('../src/runner/executor.js')
  const rt2 = createRuntime({
    ctx: fakeCtx,
    executor: createMockExecutor({ delayMs: 1 }),
    config: { dataDir: path.join(root, 'data-catalog'), port: 0 },
    logger: silent,
    cwd: root,
    homeDir: path.join(root, 'home'),
  })
  await rt2.start()
  const server2 = http.createServer((req, res) => rt2.uiRouter(req, res))
  await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve))
  try {
    const res = await fetch(`http://127.0.0.1:${server2.address().port}/bridgedeck/api/models`)
    const body = await res.json()
    assert.equal(body.available, true)
    assert.equal(body.defaultRef, 'opencode-go/deepseek-v4.1-flash')
    assert.deepEqual(body.groups.map((group) => group.id), ['deepseek', 'opencode-go'])
    assert.deepEqual(body.groups[1].models, [{ id: 'deepseek-v4.1-flash', name: 'Flash' }])
  } finally {
    await new Promise((resolve) => server2.close(resolve))
    await rt2.stop()
  }
})

test('默认模型：config 读写落盘 + 非法值 400', async () => {
  const before = await get('/bridgedeck/api/config')
  assert.equal(before.body.defaultModel, '')
  const saved = await post('/bridgedeck/api/config', { defaultModel: 'opencode-go/deepseek-v4.1-flash' })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.saved.defaultModel, 'opencode-go/deepseek-v4.1-flash')
  const onDisk = JSON.parse(fs.readFileSync(saved.body.files[0], 'utf8'))
  assert.equal(onDisk.defaultModel, 'opencode-go/deepseek-v4.1-flash')
  const restored = await post('/bridgedeck/api/config', { defaultModel: '' })
  assert.equal(restored.status, 200)
  assert.equal(restored.body.saved.defaultModel, '')
  assert.equal((await post('/bridgedeck/api/config', { defaultModel: 'no-slash' })).status, 400)
})

test('总览里能看到任务实际使用的模型', async () => {
  rt.store.updateTask('t2', { model: 'opencode-go/deepseek-v4.1-flash' })
  const { body } = await get('/bridgedeck/api/summary')
  const row = body.recent.find((item) => item.taskId === 't2')
  assert.equal(row.model, 'opencode-go/deepseek-v4.1-flash')
})

test('未知接口 404、缺参数 400', async () => {
  assert.equal((await get('/bridgedeck/api/nope')).status, 404)
  assert.equal((await get('/bridgedeck/api/diff?left=t1')).status, 400)
  assert.equal((await get('/bridgedeck/api/series')).status, 400)
})
