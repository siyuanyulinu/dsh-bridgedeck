import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRuntime } from '../src/runtime.js'
import { createMockExecutor } from '../src/runner/executor.js'
import { loadMcpSdk, importFromSdk } from '../src/server/mcp.js'

const silent = { warn() {}, info() {}, error() {} }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-http-'))
let rt = null
let base = ''
let token = ''

before(async () => {
  rt = createRuntime({
    executor: createMockExecutor({ delayMs: 10 }),
    config: { dataDir: path.join(root, 'data'), port: 0 },
    logger: silent,
    cwd: root,
    homeDir: path.join(root, 'home'),
  })
  await rt.start()
  base = `http://127.0.0.1:${rt.api.address.port}`
  token = rt.cfg.token
})

after(async () => {
  if (rt) await rt.stop()
})

const auth = () => ({ Authorization: `Bearer ${token}` })
const post = (p, body, headers = {}) =>
  fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(), ...headers }, body: JSON.stringify(body ?? {}) })
const get = (p, headers = auth()) => fetch(`${base}${p}`, { headers })

test('GET /health 免鉴权且最小暴露（不泄露本机目录）；GET /api/capabilities 鉴权后返回边界', async () => {
  const res = await fetch(`${base}/health`)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.equal(body.name, 'dsh-bridgedeck')
  assert.equal(body.port, rt.api.address.port)
  assert.equal(body.dataDir, undefined)
  assert.equal(body.sandboxDir, undefined)
  assert.equal(body.stats.running, 0)

  assert.equal((await fetch(`${base}/api/capabilities`)).status, 401)
  const capRes = await get('/api/capabilities')
  assert.equal(capRes.status, 200)
  const cap = await capRes.json()
  assert.equal(cap.sandboxDir, path.join(root, 'data', 'sandbox'))
  assert.deepEqual(cap.targetCwdAllowlist, [])
})

test('除 /health 外都要求 Bearer token', async () => {
  assert.equal((await fetch(`${base}/api/tasks`)).status, 401)
  assert.equal((await fetch(`${base}/api/tasks`, { headers: { Authorization: 'Bearer wrong' } })).status, 401)
  assert.equal((await get('/api/tasks')).status, 200)
})

test('HTTP 派单 → 查状态 → 等回执闭环', async () => {
  const created = await post('/api/dispatch', { prompt: '把 src/a.js 的 x 改成 y', title: 'HTTP 任务' })
  assert.equal(created.status, 202)
  const task = await created.json()
  assert.equal(task.title, 'HTTP 任务')
  assert.equal(task.targetCwd, rt.cfg.sandboxDir)

  const statusRes = await get(`/api/status/${task.taskId}`)
  assert.equal(statusRes.status, 200)

  const waited = await post(`/api/wait/${task.taskId}`, { timeout_ms: 5000 })
  const out = await waited.json()
  assert.equal(out.task.status, 'succeeded')
  assert.match(out.task.resultMarkdown, /HTTP 任务/)
  assert.equal(out.task.resultJson.mock, true)
})

test('派单可指定模型：状态与回执里都带 model', async () => {
  const created = await post('/api/dispatch', { prompt: '指定模型跑一次', model: 'opencode-go/deepseek-v4.1-flash' })
  assert.equal(created.status, 202)
  const task = await created.json()
  assert.equal(task.model, 'opencode-go/deepseek-v4.1-flash')
  const waited = await post(`/api/wait/${task.taskId}`, { timeout_ms: 5000 })
  const out = await waited.json()
  assert.equal(out.task.status, 'succeeded')
  assert.equal(out.task.model, 'opencode-go/deepseek-v4.1-flash')
})

test('事件重放（follow=0）拿到有序事件', async () => {
  const created = await post('/api/dispatch', { prompt: '事件测试' })
  const { taskId } = await created.json()
  await post(`/api/wait/${taskId}`, { timeout_ms: 5000 })
  const res = await get(`/api/events/${taskId}?follow=0`)
  const body = await res.json()
  assert.ok(body.events.length >= 3)
  const kinds = body.events.map((e) => e.kind)
  assert.ok(kinds.includes('done'))
  for (let i = 1; i < body.events.length; i++) {
    assert.ok(body.events[i].seq > body.events[i - 1].seq)
  }
})

test('SSE：连上后能收到终态事件', async () => {
  rt.runner; // 使用同一个 runner
  const slow = createRuntime({
    executor: createMockExecutor({ delayMs: 120 }),
    config: { dataDir: path.join(root, 'data-sse'), port: 0 },
    logger: silent,
    cwd: root,
    homeDir: path.join(root, 'home'),
  })
  await slow.start()
  try {
    const sseBase = `http://127.0.0.1:${slow.api.address.port}`
    const created = await fetch(`${sseBase}/api/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${slow.cfg.token}` },
      body: JSON.stringify({ prompt: 'SSE 任务' }),
    }).then((r) => r.json())

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    const res = await fetch(`${sseBase}/api/events/${created.taskId}?token=${slow.cfg.token}`, { signal: controller.signal })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
        if (text.includes('event: done')) break
      }
    } finally {
      clearTimeout(timer)
      controller.abort()
      reader.cancel().catch(() => {})
    }
    assert.match(text, /event: done/)
    assert.match(text, /"status":"succeeded"/)
  } finally {
    await slow.stop()
  }
})

test('target_cwd 越界 → 400 且带明确错误码', async () => {
  const res = await post('/api/dispatch', { prompt: 'x', target_cwd: path.join(root, 'outside') })
  assert.equal(res.status, 400)
  const body = await res.json()
  assert.equal(body.error.code, 'BRIDGEDECK_CWD_DENIED')
})

test('非法 JSON 与超大请求体被拒绝（且不污染 keep-alive 连接）', async () => {
  const bad = await fetch(`${base}/api/dispatch`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth() }, body: '{oops',
  })
  assert.equal(bad.status, 400)

  const huge = await fetch(`${base}/api/dispatch`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth() }, body: JSON.stringify({ prompt: 'x'.repeat(2 << 20) }),
  })
  assert.equal(huge.status, 413)

  // 紧接着再来一个正常请求：坏连接不能把后面的请求带崩
  assert.equal((await get('/api/tasks')).status, 200)
})

test('MCP：真客户端握手 + 5 个工具 + 派单', async (t) => {
  const sdk = await loadMcpSdk()
  if (!sdk || !sdk.z) {
    t.skip('本机解析不到 @modelcontextprotocol/sdk，跳过 MCP 实测（REST 已覆盖）')
    return
  }
  const { Client } = await importFromSdk('client/index.js')
  const { StreamableHTTPClientTransport } = await importFromSdk('client/streamableHttp.js')
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
  const client = new Client({ name: 'bd-test', version: '0.0.0' }, { capabilities: {} })
  await client.connect(transport)
  try {
    const listed = await client.listTools()
    const names = listed.tools.map((tool) => tool.name).sort()
    assert.deepEqual(names, [
      'bridgedeck_cancel', 'bridgedeck_check_rules', 'bridgedeck_diff', 'bridgedeck_dispatch',
      'bridgedeck_lineage', 'bridgedeck_search', 'bridgedeck_series', 'bridgedeck_status',
      'bridgedeck_stream', 'bridgedeck_wait_result',
    ])

    const called = await client.callTool({ name: 'bridgedeck_dispatch', arguments: { prompt: 'MCP 派单测试', wait_ms: 5000 } })
    const text = called.content?.[0]?.text ?? ''
    const payload = JSON.parse(text)
    assert.equal(payload.task.title.startsWith('MCP'), true)
    const waited = payload.task.taskId
      ? await client.callTool({ name: 'bridgedeck_wait_result', arguments: { task_id: payload.task.taskId, timeout_ms: 5000 } })
      : null
    const result = JSON.parse(waited.content[0].text)
    assert.equal(result.status, 'succeeded')
    assert.match(result.markdown, /MCP 派单测试/)

    // 只读查询工具：检索 / 血缘 / 门禁（空项目 → nodata）
    const searched = JSON.parse((await client.callTool({ name: 'bridgedeck_search', arguments: { q: 'MCP 派单测试' } })).content[0].text)
    assert.ok(searched.tasks.length >= 1)
    const lineage = JSON.parse((await client.callTool({ name: 'bridgedeck_lineage', arguments: {} })).content[0].text)
    assert.ok(lineage.nodes.length >= 1)
    const gate = JSON.parse((await client.callTool({ name: 'bridgedeck_check_rules', arguments: { project: 'none' } })).content[0].text)
    assert.equal(gate.latestOverall, 'nodata')
  } finally {
    await client.close().catch(() => {})
  }
})
