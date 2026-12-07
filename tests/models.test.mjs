import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatModelRef,
  listHostModels,
  normalizeDefaultModel,
  parseModelRef,
  resolveModelSelection,
} from '../src/engine/models.js'
import { createDshExecutor } from '../src/runner/executor.js'

// ---------------------------------------------------------------- 假宿主服务
function fakeLlm(providers = {}) {
  return {
    listProviders: () => Object.keys(providers).map((id) => ({ id, name: id })),
    listModels: async (id) => {
      if (!(id in providers)) throw new Error(`unknown provider ${id}`)
      return providers[id]
    },
  }
}

function fakeDefaults(selection) {
  return { currentSelection: () => (selection ? { ...selection } : undefined) }
}

// ------------------------------------------------------------------ 模型引用
test('parseModelRef / formatModelRef', () => {
  assert.deepEqual(parseModelRef('opencode-go/deepseek-v4.1-flash'), { provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
  assert.deepEqual(parseModelRef('  a/b  '), { provider: 'a', model: 'b' })
  assert.equal(parseModelRef(''), null)
  assert.equal(parseModelRef('no-slash'), null)
  assert.equal(parseModelRef('/model'), null)
  assert.equal(parseModelRef('provider/'), null)
  assert.equal(parseModelRef(null), null)
  assert.equal(formatModelRef({ provider: 'p', model: 'm' }), 'p/m')
  assert.equal(formatModelRef(null), '')
})

test('normalizeDefaultModel：空=继承，非空必须是 provider/model', () => {
  assert.equal(normalizeDefaultModel(''), '')
  assert.equal(normalizeDefaultModel('   '), '')
  assert.equal(normalizeDefaultModel(undefined), '')
  assert.equal(normalizeDefaultModel('a/b'), 'a/b')
  assert.equal(normalizeDefaultModel(' a / b '), 'a/b')
  assert.throws(() => normalizeDefaultModel('a-b'), (error) => error.code === 'BRIDGEDECK_MODEL_INVALID')
})

// -------------------------------------------------------------------- 模型清单
test('listHostModels：分组排序 + 默认项', async () => {
  const catalog = await listHostModels({
    llm: fakeLlm({
      'opencode-go': [{ id: 'deepseek-v4.1-flash', name: 'Flash' }],
      deepseek: [{ id: 'deepseek-chat' }],
    }),
    defaults: fakeDefaults({ provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' }),
  })
  assert.equal(catalog.available, true)
  assert.equal(catalog.defaultRef, 'opencode-go/deepseek-v4.1-flash')
  assert.deepEqual(catalog.groups.map((group) => group.id), ['deepseek', 'opencode-go'])
  assert.deepEqual(catalog.groups[1].models, [{ id: 'deepseek-v4.1-flash', name: 'Flash' }])
})

test('listHostModels：provider 报错只影响该分组', async () => {
  const llm = {
    listProviders: () => [{ id: 'ok' }, { id: 'broken' }],
    listModels: async (id) => {
      if (id === 'broken') throw new Error('boom')
      return [{ id: 'm1' }]
    },
  }
  const catalog = await listHostModels({ llm, defaults: fakeDefaults(null) })
  const broken = catalog.groups.find((group) => group.id === 'broken')
  assert.match(broken.error, /boom/)
  assert.equal(catalog.groups.find((group) => group.id === 'ok').models.length, 1)
})

test('listHostModels：没有 llm 服务时明确标记不可用', async () => {
  const catalog = await listHostModels({ llm: undefined, defaults: fakeDefaults(null) })
  assert.equal(catalog.available, false)
  assert.deepEqual(catalog.groups, [])
})

// -------------------------------------------------------------------- 解析优先级
test('resolveModelSelection：单次指定 > 插件默认 > DSH 默认', async () => {
  const host = {
    llm: fakeLlm({ 'opencode-go': [{ id: 'flash' }, { id: 'pro' }], deepseek: [{ id: 'deepseek-chat' }] }),
    defaults: fakeDefaults({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }),
  }

  const requested = await resolveModelSelection({ requested: 'opencode-go/pro', configured: 'opencode-go/flash', ...host })
  assert.equal(requested.ref, 'opencode-go/pro')
  assert.equal(requested.source, 'requested')

  const configured = await resolveModelSelection({ requested: '', configured: 'opencode-go/flash', ...host })
  assert.equal(configured.ref, 'opencode-go/flash')
  assert.equal(configured.source, 'configured')

  const inherited = await resolveModelSelection({ ...host })
  assert.equal(inherited.ref, 'deepseek/deepseek-chat')
  assert.equal(inherited.reasoningEffort, 'high')
  assert.equal(inherited.source, 'dsh-default')
})

test('resolveModelSelection：没有任何路由时给出可操作报错', async () => {
  await assert.rejects(
    resolveModelSelection({ defaults: fakeDefaults(null) }),
    (error) => error.code === 'BRIDGEDECK_NO_MODEL' && /defaultModel|model 参数/.test(error.message),
  )
})

test('resolveModelSelection：不存在/不可用的模型直接拒绝', async () => {
  const llm = fakeLlm({ 'opencode-go': [{ id: 'flash' }] })
  await assert.rejects(
    resolveModelSelection({ requested: 'opencode-go/not-there', llm }),
    (error) => error.code === 'BRIDGEDECK_MODEL_UNAVAILABLE' && /not-there/.test(error.message),
  )
  await assert.rejects(
    resolveModelSelection({ requested: 'nope/flash', llm }),
    (error) => error.code === 'BRIDGEDECK_MODEL_UNAVAILABLE',
  )
})

// ------------------------------------------------------------------ 执行器接线
function fakeCtx({ onTurnEnd = true, sessions } = {}) {
  const captured = { agentOptions: null, meta: null, sessionId: null, followups: 0 }
  let sink = null
  const ctx = {
    get(name) {
      if (name === 'agents') {
        return {
          async create(options) {
            captured.agentOptions = options.agentOptions
            captured.meta = options.meta
            captured.sessionId = options.sessionId
            return {
              agent: {
                async followup(message) {
                  captured.followups += 1
                  captured.message = message
                  if (onTurnEnd) {
                    // 模拟宿主：下一拍推一个 turn/end，让执行器知道这一轮真的结束了
                    setTimeout(() => sink?.({ id: options.sessionId }, { type: 'turn/end', data: {} }), 1)
                  }
                },
                async whenIdle() {},
                cancel() {},
              },
              async dispose() {},
            }
          },
        }
      }
      if (name === 'sessions') return sessions
      return undefined
    },
    on(_name, listener) { sink = listener },
    off() {},
  }
  return { ctx, captured }
}

const sessionsWith = (messages) => ({ get: () => ({ deriveMessages: () => messages }) })

test('执行器：把解析出的模型写进 agentOptions，并把真实模型记进回执', async () => {
  const { ctx, captured } = fakeCtx({ sessions: sessionsWith([{ role: 'assistant', content: [{ type: 'text', text: '完成' }] }]) })
  const events = []
  const executor = createDshExecutor({
    ctx,
    logger: { info() {}, warn() {}, error() {} },
    resolveModel: async () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash', source: 'configured', ref: 'opencode-go/deepseek-v4.1-flash' }),
    turnGraceMs: 50,
  })
  const run = executor.start({ task: { id: 't1', title: 'T' }, prompt: '干活', cwd: 'C:/tmp', onEvent: (event) => events.push(event) })
  const result = await run.promise

  assert.deepEqual(captured.agentOptions, { provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
  assert.equal(captured.meta.cwd, 'C:/tmp')
  assert.equal(captured.followups, 1)
  assert.equal(result.markdown, '完成')
  assert.equal(result.json.model, 'opencode-go/deepseek-v4.1-flash')
  assert.equal(result.json.modelSource, 'configured')
  assert.ok(events.some((event) => event.status === 'model-selected' && event.model === 'opencode-go/deepseek-v4.1-flash'))
  assert.ok(events.some((event) => event.status === 'agent-ready'))
})

test('执行器：没有助手消息时失败并给出模型与排查方向（不再静默成功）', async () => {
  const { ctx } = fakeCtx({ sessions: sessionsWith([]) })
  const executor = createDshExecutor({
    ctx,
    logger: { info() {}, warn() {}, error() {} },
    resolveModel: async () => ({ provider: 'p', model: 'm', source: 'requested', ref: 'p/m' }),
    turnGraceMs: 50,
  })
  const run = executor.start({ task: { id: 't2', title: 'T' }, prompt: '干活', cwd: 'C:/tmp', onEvent: () => {} })
  await assert.rejects(run.promise, (error) => error.code === 'BRIDGEDECK_EMPTY_RESULT' && /p\/m/.test(error.message))
})

test('执行器：显式 model 在没有解析器时也能用；没有 model 则明确报错', async () => {
  const { ctx, captured } = fakeCtx({ sessions: sessionsWith([{ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }]) })
  const executor = createDshExecutor({ ctx, turnGraceMs: 50, logger: { info() {}, warn() {}, error() {} } })

  const run = executor.start({ task: { id: 't3', title: 'T', model: 'deepseek/deepseek-chat' }, prompt: 'x', cwd: 'C:/tmp', onEvent: () => {} })
  await run.promise
  assert.deepEqual(captured.agentOptions, { provider: 'deepseek', model: 'deepseek-chat' })

  const bad = executor.start({ task: { id: 't4', title: 'T' }, prompt: 'x', cwd: 'C:/tmp', onEvent: () => {} })
  await assert.rejects(bad.promise, (error) => error.code === 'BRIDGEDECK_NO_MODEL')
})
