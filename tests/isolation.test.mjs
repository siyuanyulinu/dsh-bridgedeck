import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRuntime } from '../src/runtime.js'
import { createRunner } from '../src/runner/queue.js'
import { createMockExecutor } from '../src/runner/executor.js'
import { openStore } from '../src/store/db.js'
import { resolveConfig } from '../src/config.js'

const silent = { warn() {}, info() {}, error() {} }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-iso-'))

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.end())
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

test('数据目录落在工作区之外，且工作区里没有新增文件', async () => {
  const workspace = path.join(root, 'ws', 'proj')
  fs.mkdirSync(workspace, { recursive: true })
  const before = fs.readdirSync(workspace)
  const rt = createRuntime({
    executor: createMockExecutor({ delayMs: 1 }),
    // 端口用系统分配的：本机装好插件后 51688 是真的被占用的
    config: { port: 0 },
    logger: silent,
    cwd: workspace,
    homeDir: path.join(root, 'home'),
  })
  assert.equal(rt.cfg.dataDir, path.join(root, 'ws', 'dsh-bridgedeck'))
  await rt.start()
  try {
    const task = rt.runner.dispatch({ prompt: '隔离测试' })
    await rt.runner.waitResult(task.taskId, { timeoutMs: 2000 })
    // 派单默认在沙箱目录里跑
    assert.equal(task.targetCwd, rt.cfg.sandboxDir)
    assert.ok(rt.cfg.sandboxDir.startsWith(rt.cfg.dataDir))
    // 工作区根目录没有被写入任何东西
    assert.deepEqual(fs.readdirSync(workspace), before)
  } finally {
    await rt.stop()
  }
})

test('与已装插件端口共存：51630 被占时仍能在 51688 起来', async (t) => {
  const occupied = path.join(root, 'occupied')
  fs.mkdirSync(occupied, { recursive: true })
  let other = null
  try {
    other = await listenOn(51630) // 本机 dsh-as-mcp-server 的实际默认端口
  } catch {
    t.skip('51630 已被真实服务占用，跳过共存测试')
    return
  }
  let rt = null
  try {
    rt = createRuntime({
      executor: createMockExecutor({ delayMs: 1 }),
      config: { dataDir: occupied, port: 51688 },
      logger: silent,
      cwd: occupied,
      homeDir: path.join(root, 'home'),
    })
    await rt.start()
    assert.equal(rt.api.address.port, 51688)
    const health = await fetch('http://127.0.0.1:51688/health').then((r) => r.json())
    assert.equal(health.ok, true)
    // 51630 上仍然是别人的服务，没被我们抢
    assert.equal(other.listening, true)
  } catch (error) {
    if (String(error?.code ?? '').includes('EADDRINUSE') || /EADDRINUSE/.test(String(error?.message))) {
      t.skip('本机 51688 已被占用，跳过共存测试')
      return
    }
    throw error
  } finally {
    if (rt) await rt.stop()
    other?.close()
  }
})

test('stop() 之后端口释放（可干净卸载）', async () => {
  const dataDir = path.join(root, 'unload')
  fs.mkdirSync(dataDir, { recursive: true })
  const rt = createRuntime({
    executor: createMockExecutor({ delayMs: 1 }),
    config: { dataDir, port: 0 },
    logger: silent,
    cwd: dataDir,
    homeDir: path.join(root, 'home'),
  })
  await rt.start()
  const port = rt.api.address.port
  await assert.rejects(listenOn(port), (error) => error.code === 'EADDRINUSE') // 在跑的时候端口是被占的
  await rt.stop()
  const again = await listenOn(port) // 停掉之后能立刻被别的东西抢占 = 干净释放
  await new Promise((resolve) => again.close(resolve))
})

test('插件不具备 agents 服务时：派单失败但要给出明确错误码，不崩', async () => {
  const { createDshExecutor } = await import('../src/runner/executor.js')
  const dataDir = path.join(root, 'noagents')
  fs.mkdirSync(dataDir, { recursive: true })
  const cfg = resolveConfig({ dataDir }, { homeDir: path.join(root, 'home') })
  const store = openStore({ file: path.join(dataDir, 'x.db'), engine: 'json', logger: silent })
  const runner = createRunner({
    store,
    executor: createDshExecutor({ ctx: null, logger: silent }),
    maxConcurrent: 1,
    taskTimeoutMs: 2000,
    defaultCwd: cfg.sandboxDir,
    logger: silent,
  })
  try {
    const task = runner.dispatch({ prompt: 'x' })
    const out = await runner.waitResult(task.taskId, { timeoutMs: 2000 })
    assert.equal(out.task.status, 'failed')
    assert.match(out.task.error, /ctx\.agents 不可用/)
  } finally {
    runner.close()
    store.close()
  }
})

test('resources: 端口 0 = 由系统分配，不会去抢保留端口', async () => {
  const dataDir = path.join(root, 'ephemeral')
  fs.mkdirSync(dataDir, { recursive: true })
  const rt = createRuntime({
    executor: createMockExecutor({ delayMs: 1 }),
    config: { dataDir, port: 0 },
    logger: silent,
    cwd: dataDir,
    homeDir: path.join(root, 'home'),
  })
  await rt.start()
  try {
    const port = rt.api.address.port
    assert.ok(port > 0 && port !== 51630 && port !== 51688)
  } finally {
    await rt.stop()
  }
})
