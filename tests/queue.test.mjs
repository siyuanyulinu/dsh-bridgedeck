import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../src/store/db.js'
import { createRunner } from '../src/runner/queue.js'
import { createMockExecutor } from '../src/runner/executor.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-queue-'))
const silent = { warn() {}, info() {}, error() {} }
let seq = 0
function makeRunner(opts = {}) {
  const store = openStore({ file: path.join(root, `q-${++seq}.db`), engine: 'json', logger: silent })
  const runner = createRunner({
    store,
    executor: opts.executor ?? createMockExecutor({ delayMs: 1 }),
    maxConcurrent: opts.maxConcurrent ?? 2,
    taskTimeoutMs: opts.taskTimeoutMs ?? 5000,
    defaultCwd: root,
    logger: silent,
    ...opts.extra,
  })
  return { store, runner }
}

const terminal = (t) => ['succeeded', 'failed', 'cancelled', 'timeout'].includes(t.status)

/** 等终态：必须让出宏任务，否则会饿死定时器（纯微任务自旋）。 */
async function untilDone(runner, taskId, timeoutMs = 3000) {
  const started = Date.now()
  let cursor = 0
  for (;;) {
    const task = runner.status(taskId)
    if (task && terminal(task)) return task
    if (Date.now() - started > timeoutMs) throw new Error(`等待任务终态超时：${task?.status}`)
    const out = await runner.waitFor(taskId, { since: cursor, timeoutMs: 20 })
    if (out.events.length) cursor = out.events[out.events.length - 1].seq
    else await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** 记录并发峰值的执行器，用于验证 maxConcurrent。 */
function createTrackedExecutor({ delayMs = 10, settle = true } = {}) {
  let concurrent = 0
  let peak = 0
  const rejects = new Map()
  return {
    kind: 'tracked',
    get peak() { return peak },
    start({ task, onEvent }) {
      concurrent += 1
      peak = Math.max(peak, concurrent)
      const promise = new Promise((resolve, reject) => {
        if (!settle) { rejects.set(task.id, reject); return }
        setTimeout(() => {
          concurrent = Math.max(0, concurrent - 1)
          onEvent({ kind: 'assistant', text: 'done' })
          resolve({ markdown: '# ok', json: { ok: true } })
        }, delayMs)
      })
      return {
        promise,
        cancel() {
          concurrent = Math.max(0, concurrent - 1)
          rejects.get(task.id)?.(Object.assign(new Error('cancelled'), { code: 'BRIDGEDECK_CANCELLED' }))
        },
      }
    },
    dispose() {},
  }
}

test('派单成功：事件有序、回执落库、状态收敛', async () => {
  const { store, runner } = makeRunner()
  const task = runner.dispatch({ prompt: '把 a 改成 b', title: '小改' })
  // dispatch 内部会立刻 pump，所以返回值可能已经是 running（状态是实时的，如实返回）
  assert.ok(['queued', 'running'].includes(task.status))
  assert.equal(task.taskId.startsWith('bd-'), true)

  const done = await untilDone(runner, task.taskId)
  assert.equal(done.status, 'succeeded')
  assert.match(done.resultMarkdown, /小改/)
  assert.equal(done.resultJson.mock, true)

  const kinds = store.listEvents(task.taskId).map((e) => e.data.kind)
  assert.ok(kinds.includes('status'))
  assert.ok(kinds.includes('assistant'))
  assert.ok(kinds.includes('done'))
  assert.equal(kinds[kinds.length - 1], 'done')
  assert.equal(store.listEvents(task.taskId)[0].data.status, 'queued')

  runner.close()
  store.close()
})

test('派单失败：状态 failed 且带错误信息', async () => {
  const { store, runner } = makeRunner({ executor: createMockExecutor({ delayMs: 1, failWith: '工具挂了' }) })
  const task = runner.dispatch({ prompt: 'x' })
  const done = await untilDone(runner, task.taskId)
  assert.equal(done.status, 'failed')
  assert.match(done.error, /工具挂了/)
  runner.close()
  store.close()
})

test('排队阶段取消：不占用执行器', async () => {
  const executor = createTrackedExecutor({ delayMs: 20 })
  const { store, runner } = makeRunner({ executor, maxConcurrent: 1 })
  const first = runner.dispatch({ prompt: 'first' })
  const second = runner.dispatch({ prompt: 'second' })
  const out = runner.cancel(second.taskId)
  assert.equal(out.ok, true)
  assert.equal(runner.status(second.taskId).status, 'cancelled')
  await untilDone(runner, first.taskId)
  runner.close()
  store.close()
})

test('执行中取消', async () => {
  const { store, runner } = makeRunner({ executor: createMockExecutor({ delayMs: 200 }) })
  const task = runner.dispatch({ prompt: 'long' })
  await runner.waitFor(task.taskId, { since: 0, timeoutMs: 100 })
  const out = runner.cancel(task.taskId)
  assert.equal(out.ok, true)
  const done = await untilDone(runner, task.taskId)
  assert.equal(done.status, 'cancelled')
  runner.close()
  store.close()
})

test('重复取消已终态任务会被拒绝', async () => {
  const { store, runner } = makeRunner()
  const task = runner.dispatch({ prompt: 'x' })
  await untilDone(runner, task.taskId)
  const out = runner.cancel(task.taskId)
  assert.equal(out.ok, false)
  assert.equal(out.error, 'BRIDGEDECK_ALREADY_FINISHED')
  runner.close()
  store.close()
})

test('超时：队列自己收口（不依赖执行器 settle）', async () => {
  const executor = createTrackedExecutor({ settle: false })
  const { store, runner } = makeRunner({ executor, taskTimeoutMs: 40 })
  const task = runner.dispatch({ prompt: 'hang' })
  const done = await untilDone(runner, task.taskId, 2000)
  assert.equal(done.status, 'timeout')
  assert.match(done.error, /超过 40ms/)
  runner.close()
  store.close()
})

test('并发上限生效', async () => {
  const executor = createTrackedExecutor({ delayMs: 25 })
  const { store, runner } = makeRunner({ executor, maxConcurrent: 2 })
  const tasks = [1, 2, 3, 4, 5].map((i) => runner.dispatch({ prompt: `task-${i}` }))
  await Promise.all(tasks.map((t) => untilDone(runner, t.taskId)))
  assert.equal(executor.peak, 2)
  const statuses = tasks.map((t) => runner.status(t.taskId).status)
  assert.deepEqual(statuses, Array(5).fill('succeeded'))
  runner.close()
  store.close()
})

test('waitFor：since 游标只返回增量', async () => {
  const { store, runner } = makeRunner({ executor: createMockExecutor({ delayMs: 1 }) })
  const task = runner.dispatch({ prompt: 'x' })
  const first = await runner.waitFor(task.taskId, { since: 0, timeoutMs: 1000 })
  assert.ok(first.events.length >= 1)
  const cursor = first.events[first.events.length - 1].seq
  await untilDone(runner, task.taskId)
  const rest = await runner.waitFor(task.taskId, { since: cursor, timeoutMs: 1000 })
  assert.ok(rest.events.every((e) => e.seq > cursor))
  runner.close()
  store.close()
})

test('派单可以指定模型，并原样记进任务', async () => {
  const { store, runner } = makeRunner()
  const task = runner.dispatch({ prompt: '用指定模型跑', model: 'opencode-go/deepseek-v4.1-flash' })
  assert.equal(task.model, 'opencode-go/deepseek-v4.1-flash')
  assert.equal(runner.status(task.taskId).model, 'opencode-go/deepseek-v4.1-flash')
  await untilDone(runner, task.taskId)
  runner.close()
  store.close()
})

test('入参校验：空 prompt 拒绝；target_cwd 越界拒绝', () => {
  const { store, runner } = makeRunner({
    extra: {
      resolveCwd: (requested) => (requested && requested.includes('forbidden')
        ? { error: '不在白名单', code: 'BRIDGEDECK_CWD_DENIED' }
        : { cwd: root }),
    },
  })
  assert.throws(() => runner.dispatch({ prompt: '   ' }), /prompt 不能为空/)
  assert.throws(() => runner.dispatch({ prompt: 'ok', targetCwd: '/forbidden/dir' }), (e) => e.code === 'BRIDGEDECK_CWD_DENIED')
  runner.close()
  store.close()
})

test('list / search 可用', async () => {
  const { store, runner } = makeRunner()
  const task = runner.dispatch({ prompt: '统计回测胜率', title: '统计' })
  await untilDone(runner, task.taskId)
  assert.equal(runner.list({ limit: 10 }).length, 1)
  assert.equal(runner.search('回测').length, 1)
  runner.close()
  store.close()
})
