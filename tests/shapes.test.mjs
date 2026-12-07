import test from 'node:test'
import assert from 'node:assert/strict'
import {
  collectText,
  extractSessionId,
  extractToolInfo,
  normalizeSessionEvent,
  describeShape,
} from '../src/runner/shapes.js'
import { toBridgeEvent, createMockExecutor } from '../src/runner/executor.js'

test('collectText：覆盖官方 Message.content 结构', () => {
  assert.equal(collectText({ role: 'assistant', content: [{ type: 'text', text: '你好' }] }), '你好')
  assert.equal(collectText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'ab')
  assert.equal(collectText([{ type: 'text', text: 'x' }]), 'x')
})

test('collectText：兼容 {text}/{delta}/嵌套 message', () => {
  assert.equal(collectText({ text: 'plain' }), 'plain')
  assert.equal(collectText({ delta: 'chunk' }), 'chunk')
  assert.equal(collectText({ message: { content: [{ type: 'text', text: 'nested' }] } }), 'nested')
  assert.equal(collectText({ parts: ['a', 'b'] }), 'ab')
})

test('collectText：忽略非文本块且不抛错', () => {
  assert.equal(collectText({ content: [{ type: 'image', source: 'x' }] }), '')
  assert.equal(collectText(null), '')
  const cyclic = { content: [] }
  cyclic.content.push(cyclic)
  assert.doesNotThrow(() => collectText(cyclic))
})

test('collectText：遵守 maxChars 上限', () => {
  const out = collectText({ text: 'x'.repeat(100) }, { maxChars: 10 })
  assert.equal(out.length, 10)
})

test('normalizeSessionEvent：三种派发形态都要吃下', () => {
  const a = normalizeSessionEvent({ id: 's1' }, { type: 'turn/end', data: {} })
  assert.equal(a.sessionId, 's1')
  assert.equal(a.type, 'turn/end')

  const b = normalizeSessionEvent({ session: { sessionId: 's2' }, event: { type: 'tool/result', data: {} } })
  assert.equal(b.sessionId, 's2')
  assert.equal(b.type, 'tool/result')

  const c = normalizeSessionEvent({ type: 'assistant/message', sessionId: 's3', data: {} })
  assert.equal(c.sessionId, 's3')

  assert.equal(normalizeSessionEvent(null, null), null)
  assert.equal(normalizeSessionEvent({ foo: 1 }, { bar: 2 }), null)
})

test('extractSessionId 与 extractToolInfo', () => {
  assert.equal(extractSessionId({ id: 'x' }), 'x')
  assert.equal(extractSessionId({ session: { id: 'y' } }), 'y')
  assert.equal(extractSessionId({}), null)
  assert.deepEqual(extractToolInfo({ name: 'write', isError: true }), { name: 'write', isError: true })
  assert.deepEqual(extractToolInfo({ exec: { name: 'read' }, ok: false }), { name: 'read', isError: true })
  assert.equal(extractToolInfo({}), null)
})

test('describeShape 只描述结构，不泄露内容', () => {
  const shape = describeShape({ content: [{ type: 'text', text: 'sensitive' }] })
  assert.equal(shape.includes('sensitive'), false)
  assert.ok(shape.includes('content'))
})

test('toBridgeEvent：会话事件映射成稳定词表', () => {
  assert.deepEqual(toBridgeEvent({ type: 'assistant/message', data: { content: [{ type: 'text', text: 'hi' }] } }), { kind: 'assistant', text: 'hi' })
  assert.deepEqual(toBridgeEvent({ type: 'tool/result', data: { name: 'edit' } }), { kind: 'tool', type: 'tool/result', name: 'edit', isError: false })
  assert.deepEqual(toBridgeEvent({ type: 'turn/end', data: {} }), { kind: 'status', status: 'turn-end' })
  assert.deepEqual(toBridgeEvent({ type: 'request/header', data: {} }), { kind: 'session', type: 'request/header' })
})

test('mock 执行器：正常出事件并返回回执', async () => {
  const executor = createMockExecutor({ delayMs: 1 })
  const events = []
  const run = executor.start({
    task: { id: 'x', title: 'T', targetCwd: '/tmp' },
    prompt: '干活',
    cwd: '/tmp',
    onEvent: (e) => events.push(e),
  })
  const result = await run.promise
  assert.match(result.markdown, /干活/)
  assert.deepEqual(events.map((e) => e.kind), ['assistant', 'tool', 'result'])
})

test('mock 执行器：失败与取消都会 reject', async () => {
  const failing = createMockExecutor({ delayMs: 1, failWith: 'boom' })
  await assert.rejects(failing.start({ task: { id: 'y', title: 'T' }, prompt: 'p', cwd: '/tmp', onEvent: () => {} }).promise, /boom/)

  const cancelling = createMockExecutor({ delayMs: 50 })
  const run = cancelling.start({ task: { id: 'z', title: 'T' }, prompt: 'p', cwd: '/tmp', onEvent: () => {} })
  run.cancel()
  await assert.rejects(run.promise, (error) => error.code === 'BRIDGEDECK_CANCELLED')
})
