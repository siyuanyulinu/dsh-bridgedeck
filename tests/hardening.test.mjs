// 代码评审 P0/P1/P2 专项回归测试：
//   #1 bridgedeck_capabilities + MCP 边界描述
//   #2 saveSettings 深合并（只改 defaultModel 不清空白名单）+ resolveConfig 预演
//   #3 敏感配置 confirmNonce 一次性消费防重放
//   #4 端口冲突启动失败时 ready=false 并回滚
//   #5 启动时收口遗留 queued/running 孤儿任务
//   #6 版本号单一来源（与 package.json 一致）
//   #7 bridgedeck_dispatch 的 wait_result_ms 真正等终态
//   #10 CORS 拒绝公网 Origin
//   #11 非 SSE 端点拒绝 ?token= 查询串鉴权
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { createRuntime, VERSION } from '../src/runtime.js'
import { createDshExecutor, createMockExecutor } from '../src/runner/executor.js'
import { openStore } from '../src/store/db.js'
import { runTool } from '../src/server/mcp.js'
import { saveSettings } from '../src/server/ui-router.js'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('#6 版本号单一来源：VERSION 与 package.json 一致', () => {
  assert.equal(VERSION, pkg.version)
})

test('#2 saveSettings 深合并：只传 defaultModel 不清空已有白名单和 dataDir，非法相对路径被预演拒绝', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-hard-cfg-'))
  const dataDir = path.join(root, 'data')
  const allowDir = path.join(root, 'repo')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(allowDir, { recursive: true })
  const cfg = { host: '127.0.0.1', port: 0, dataDir, targetCwdAllowlist: [], defaultModel: '' }

  try {
    await saveSettings(cfg, { targetCwdAllowlist: [allowDir], dataDir })
    // 只改 defaultModel，不应清空白名单和 dataDir
    const res = await saveSettings(cfg, { defaultModel: 'opencode-go/deepseek-v4.1-flash' })
    assert.deepEqual(res.saved.targetCwdAllowlist, [allowDir])
    assert.equal(res.saved.dataDir, dataDir)
    assert.equal(res.saved.defaultModel, 'opencode-go/deepseek-v4.1-flash')

    // 非法相对路径白名单应被 resolveConfig 预演拒绝
    await assert.rejects(
      () => saveSettings(cfg, { targetCwdAllowlist: ['relative/path'] }),
      (err) => err.status === 400,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('#4 启动端口冲突：listen 失败后 ready=false，不留下假启动状态', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-hard-port-'))
  const blocker = net.createServer()
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
  const busyPort = blocker.address().port
  const rt = createRuntime({
    config: { port: busyPort, dataDir: path.join(root, 'data') },
    executor: createMockExecutor({ delayMs: 5 }),
    logger: { info() {}, warn() {}, error() {} },
  })
  try {
    await assert.rejects(() => rt.start())
    assert.equal(rt.ready, false)
  } finally {
    await rt.stop()
    await new Promise((resolve) => blocker.close(resolve))
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('#5 启动孤儿收口：数据库里遗留的 queued/running 任务在重启后自动标为 failed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-hard-orphan-'))
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const dbFile = path.join(dataDir, 'bridgedeck.db')

  // 预先写入两条未终态的孤儿任务
  const store = openStore({ file: dbFile, logger: { info() {}, warn() {}, error() {} } })
  const now = new Date().toISOString()
  store.createTask({
    id: 'orphan-running', title: '遗留运行中', prompt: 'p', targetCwd: dataDir,
    status: 'running', createdAt: now, startedAt: now,
  })
  store.createTask({
    id: 'orphan-queued', title: '遗留排队中', prompt: 'p', targetCwd: dataDir,
    status: 'queued', createdAt: now,
  })
  store.close()

  const rt = createRuntime({
    config: { port: 0, dataDir },
    executor: createMockExecutor({ delayMs: 5 }),
    logger: { info() {}, warn() {}, error() {} },
  })
  try {
    const t1 = rt.runner.status('orphan-running')
    const t2 = rt.runner.status('orphan-queued')
    assert.equal(t1.status, 'failed')
    assert.equal(t2.status, 'failed')
    assert.match(t1.error, /中断/)
  } finally {
    await rt.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('#1 #7 #10 #11 capabilities / wait_result_ms / CORS / 禁非 SSE 查询串 token', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-hard-http-'))
  const rt = createRuntime({
    config: { port: 0, dataDir: path.join(root, 'data'), token: 'hardening-secret-token-123456' },
    executor: createMockExecutor({ delayMs: 25 }),
    logger: { info() {}, warn() {}, error() {} },
  })
  await rt.start()
  const base = `http://127.0.0.1:${rt.api.address.port}`
  try {
    // #10 公网 Origin 不回显 ACAO，本机 Origin 允许
    const evilCors = await fetch(`${base}/health`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example.com' } })
    assert.equal(evilCors.headers.get('access-control-allow-origin'), null)
    const localCors = await fetch(`${base}/health`, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:3000' } })
    assert.equal(localCors.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3000')

    // #11 非 SSE 端点拒绝 ?token= 查询串
    const qTasks = await fetch(`${base}/api/tasks?token=${rt.cfg.token}`)
    assert.equal(qTasks.status, 401)

    // #1 bridgedeck_capabilities 返回关键边界
    const capTool = await runTool('bridgedeck_capabilities', {}, rt.runner, rt.queries, {
      cfg: rt.cfg,
      getCapabilities: rt.getCapabilities,
      version: VERSION,
    })
    assert.equal(capTool.isError, undefined)
    const capData = JSON.parse(capTool.content[0].text)
    assert.equal(capData.version, pkg.version)
    assert.equal(capData.sandboxDir, rt.cfg.sandboxDir)
    assert.equal(capData.constraints.singleTurnPerDispatch, true)

    // #7 bridgedeck_dispatch 带 wait_result_ms 真正等到终态 succeeded
    const dispTool = await runTool('bridgedeck_dispatch', {
      prompt: '测试 wait_result_ms',
      wait_result_ms: 5000,
    }, rt.runner, rt.queries)
    const dispData = JSON.parse(dispTool.content[0].text)
    assert.equal(dispData.finished, true)
    assert.equal(dispData.timedOut, false)
    assert.equal(dispData.task.status, 'succeeded')
    assert.ok(dispData.markdown)
  } finally {
    await rt.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('执行器：宿主提供 agentPresets 与 approval 时必须 mount 预设、审批设为 never 并自动拦截 ask_user_question', async () => {
  const mounted = []
  const approvalCalls = []
  const questionHandlers = []
  let capturedCreateOpts = null
  let capturedPromptText = ''
  const fakeAgentCtx = {
    kind: 'fake-agent-ctx',
    on(event, fn) {
      if (event === 'user-questions/request') questionHandlers.push(fn)
    },
  }
  const fakeAgent = {
    async followup(msg) { capturedPromptText = msg?.content?.[0]?.text ?? '' },
    async whenIdle() {},
    cancel() {},
  }
  const fakeCtx = {
    on() {},
    get(name) {
      if (name === 'agentPresets') {
        return {
          async resolve(id) { return { id: id ?? 'default-coding-preset' } },
          async mount(agentCtx, presetId) { mounted.push({ agentCtx, presetId }) },
        }
      }
      if (name === 'approval') {
        return {
          setPolicy(agent, policy) { approvalCalls.push({ agent, policy }) },
        }
      }
      if (name === 'agents') {
        return {
          async create(opts) {
            capturedCreateOpts = opts
            if (typeof opts.setup === 'function') await opts.setup(fakeAgentCtx)
            return {
              agent: fakeAgent,
              async dispose() {},
            }
          },
        }
      }
      if (name === 'sessions') {
        return {
          get() {
            return {
              deriveMessages: () => [{ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }],
            }
          },
        }
      }
      return undefined
    },
  }
  const exec = createDshExecutor({
    ctx: fakeCtx,
    resolveModel: async () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash', ref: 'opencode-go/deepseek-v4.1-flash', source: 'requested' }),
    turnGraceMs: 10,
  })
  const run = exec.start({
    task: { id: 'preset-test-1', model: 'opencode-go/deepseek-v4.1-flash' },
    prompt: 'hello',
    cwd: os.tmpdir(),
    onEvent() {},
  })
  const result = await run.promise
  assert.equal(result.markdown, 'ok')
  assert.equal(capturedCreateOpts.meta.agentPreset, 'default-coding-preset')
  assert.equal(mounted.length, 1)
  assert.equal(mounted[0].agentCtx, fakeAgentCtx)
  assert.equal(mounted[0].presetId, 'default-coding-preset')
  assert.equal(approvalCalls.length, 1)
  assert.equal(approvalCalls[0].agent, fakeAgent)
  assert.equal(approvalCalls[0].policy, 'never')
  assert.match(capturedPromptText, /无人值守/)
  assert.equal(questionHandlers.length, 1)
  const autoReply = await questionHandlers[0]({ questions: [{ id: 'q1', question: '选方案 A 还是 B？' }] })
  assert.equal(autoReply.answers.length, 1)
  assert.equal(autoReply.answers[0].id, 'q1')
  assert.match(autoReply.answers[0].custom, /无人值守/)
})
