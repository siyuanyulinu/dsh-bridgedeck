import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../src/store/db.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-store-'))
const silent = { warn() {}, info() {}, error() {} }

for (const engine of ['sqlite', 'json']) {
  test(`[${engine}] 任务与事件的基本写入/读取`, () => {
    const store = openStore({ file: path.join(root, `${engine}.db`), engine, logger: silent })
    try {
      if (engine === 'sqlite') assert.equal(store.engine, 'sqlite')
      const task = store.createTask({
        id: 'bd-test-1', title: '测试任务', prompt: '把 a 改成 b', status: 'queued',
        targetCwd: '/tmp/x', sessionId: 'bd-bd-test-1', source: 'mcp', createdAt: new Date().toISOString(),
      })
      assert.equal(task.id, 'bd-test-1')
      assert.equal(task.status, 'queued')

      store.updateTask('bd-test-1', { status: 'running', startedAt: new Date().toISOString() })
      assert.equal(store.getTask('bd-test-1').status, 'running')

      const ev1 = store.appendEvent('bd-test-1', 'status', { kind: 'status', status: 'queued' })
      const ev2 = store.appendEvent('bd-test-1', 'assistant', { kind: 'assistant', text: 'hello' })
      assert.ok(ev2.seq > ev1.seq)

      const all = store.listEvents('bd-test-1')
      assert.equal(all.length, 2)
      assert.equal(all[0].data.status, 'queued')
      assert.equal(all[1].data.text, 'hello')

      const tail = store.listEvents('bd-test-1', { since: ev1.seq })
      assert.equal(tail.length, 1)
      assert.equal(tail[0].seq, ev2.seq)

      assert.equal(store.listTasks().length, 1)
      assert.equal(store.listTasks({ status: 'running' }).length, 1)
      assert.equal(store.listTasks({ status: 'succeeded' }).length, 0)
    } finally {
      store.close()
    }
  })
}

test('[sqlite] 中文全文检索命中（FTS5 或 LIKE 兜底）', () => {
  const store = openStore({ file: path.join(root, 'fts.db'), engine: 'sqlite', logger: silent })
  try {
    store.createTask({ id: 'a', title: '回归门禁', prompt: '跑科学回归门禁并比对指标', status: 'succeeded', createdAt: '2026-01-01T00:00:00Z' })
    store.createTask({ id: 'b', title: '无关任务', prompt: '写个周报', status: 'succeeded', createdAt: '2026-01-02T00:00:00Z' })
    const hits = store.search('门禁')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].id, 'a')
    assert.equal(store.search('').length, 0)
  } finally {
    store.close()
  }
})

test('搜索结果不会因为 FTS 语法字符而抛错', () => {
  const store = openStore({ file: path.join(root, 'fts2.db'), engine: 'sqlite', logger: silent })
  try {
    store.createTask({ id: 'c', title: 'NEAR OR 注入', prompt: 'a b c', status: 'queued', createdAt: '2026-01-03T00:00:00Z' })
    assert.doesNotThrow(() => store.search('NEAR(b'))
    assert.doesNotThrow(() => store.search('"unbalanced'))
  } finally {
    store.close()
  }
})

test('持久化：重开后数据还在', () => {
  const file = path.join(root, 'persist.db')
  const s1 = openStore({ file, engine: 'sqlite', logger: silent })
  s1.createTask({ id: 'p1', title: 't', prompt: 'p', status: 'queued', createdAt: '2026-01-01T00:00:00Z' })
  s1.appendEvent('p1', 'status', { kind: 'status', status: 'queued' })
  s1.close()
  const s2 = openStore({ file, engine: 'sqlite', logger: silent })
  try {
    assert.ok(s2.getTask('p1'))
    assert.equal(s2.listEvents('p1').length, 1)
  } finally {
    s2.close()
  }
})
