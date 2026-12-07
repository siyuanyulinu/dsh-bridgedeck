// Engine 等价对照测试：JS 移植 vs 本机 Python 版 BridgeDeck 的真实输出。
//
// 夹具由 `tests/py-fixtures/gen.py` 用 Python 版真实现跑出来（tests/fixtures/engine-expected.json），
// 这里逐条比对。任何一条不一致都要么是移植 bug，要么是有意的行为差异——不允许"差不离"。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { diffJson, diffMissions } from '../src/engine/diff.js'
import { unifiedDiff } from '../src/engine/difflib.js'
import {
  compareValues, evaluateProject, parseMetricPath, resolveMetricPath,
} from '../src/engine/gate.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixturePath = path.join(here, 'fixtures', 'engine-expected.json')
const fixtures = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))

/** JS 的 DiffEntry → Python model_dump 的字段名。 */
function toPyEntry(entry) {
  return {
    path: entry.path,
    kind: entry.kind,
    left: entry.left ?? null,
    right: entry.right ?? null,
    numeric_delta: entry.numericDelta ?? null,
    pct_change: entry.pctChange ?? null,
  }
}

test(`夹具来自 Python ${fixtures.pythonVersion}，覆盖 ${fixtures.diffJson.length} 组结构化 diff`, () => {
  assert.ok(fixtures.diffJson.length >= 10)
})

test('diff_json：逐条与 Python 输出一致', () => {
  for (const item of fixtures.diffJson) {
    const actual = diffJson(item.left, item.right, item.maxEntries).map(toPyEntry)
    assert.deepEqual(actual, item.expected, `用例 ${item.name} 不一致`)
  }
})

test('unified_diff：逐行与 difflib 输出一致（n=2）', () => {
  for (const item of fixtures.unifiedDiff) {
    const actual = unifiedDiff(item.a, item.b, {
      fromFile: item.fromFile, toFile: item.toFile, lineterm: '', n: item.n,
    })
    assert.deepEqual(actual, item.expected, `用例 ${item.name} 不一致`)
  }
})

test('parse_metric_path：接受/拒绝完全对齐', () => {
  for (const item of fixtures.parseMetricPath) {
    const actual = parseMetricPath(item.path)
    assert.deepEqual(actual, item.expected, `路径 ${JSON.stringify(item.path)} 不一致`)
  }
})

test('resolve_metric_path：解析结果一致', () => {
  for (const item of fixtures.resolveMetricPath) {
    const actual = resolveMetricPath(item.data, item.path)
    assert.deepEqual([actual.found, actual.value], item.expected, `路径 ${item.path} 不一致`)
  }
})

test('compare_values：结果与报错文案一致', () => {
  for (const item of fixtures.compareValues) {
    const label = `${JSON.stringify(item.actual)} ${item.operator} ${JSON.stringify(item.threshold)}`
    if (item.error) {
      assert.throws(
        () => compareValues(item.actual, item.operator, item.threshold),
        (error) => {
          const expectedMessage = item.error.replace(/^TypeError: /, '')
          assert.equal(error.message, expectedMessage, `用例 ${label} 的报错文案不一致`)
          return true
        },
        `用例 ${label} 应当抛错`,
      )
    } else {
      assert.equal(compareValues(item.actual, item.operator, item.threshold), item.expected, `用例 ${label} 不一致`)
    }
  }
})

/**
 * 数字字面量的显示差异归一化：Python 的 JSON 解析会把 `2.0` 读成 float 并 repr 成 `2.0`，
 * JS 的 JSON.parse 只能得到 2，repr 成 `2`。**只影响提示文案，不影响 pass/fail 判定**。
 * 除了这个（结构性、无法在 JS 侧还原的）差异，其余字段必须逐字符相同。
 */
function normalizeNumberLiterals(text) {
  return String(text).replace(/(\d+)\.0\b/g, '$1')
}

test('evaluate_project：门禁矩阵与 Python 版逐字段一致', () => {
  const { project, limit, rules, missions, expected } = fixtures.evaluateProject
  const tasks = missions.map((mission) => ({
    id: mission.id,
    project: mission.project,
    resultJson: mission.payload,
    timestamp: '2026-12-07T00:00:00+00:00',
  }))
  const actual = evaluateProject({ tasks, rules, project, limit })

  assert.equal(actual.passRate, expected.pass_rate)
  assert.equal(actual.latestOverall, expected.latest_overall)
  assert.equal(actual.rules.length, expected.rules.length)
  assert.deepEqual(
    actual.missions.map((m) => [m.missionId, m.overall, m.passedCount, m.failedCount, m.missingCount]),
    expected.missions.map((m) => [m.mission_id, m.overall, m.passed_count, m.failed_count, m.missing_count]),
  )
  for (const [index, mission] of actual.missions.entries()) {
    const wanted = expected.missions[index]
    assert.deepEqual(
      mission.cells.map((cell) => [cell.ruleId, cell.passed, cell.actual, normalizeNumberLiterals(cell.message)]),
      wanted.cells.map((cell) => [cell.rule_id, cell.passed, cell.actual, normalizeNumberLiterals(cell.message)]),
      `第 ${index} 轮单元格不一致`,
    )
  }
})

test('diff_missions：计数、条目与 Markdown diff 一致', () => {
  const expected = fixtures.diffMissions
  const actual = diffMissions(
    { id: 'm1', resultJson: { score: 1.0, note: 'a' }, resultMarkdown: '# 旧\n正文\n结尾' },
    { id: 'm2', resultJson: { score: 1.25, tag: 'b' }, resultMarkdown: '# 新\n正文\n结尾' },
  )
  assert.equal(actual.totalChanges, expected.total_changes)
  assert.equal(actual.addedCount, expected.added_count)
  assert.equal(actual.removedCount, expected.removed_count)
  assert.equal(actual.changedCount, expected.changed_count)
  assert.equal(actual.numericChanges, expected.numeric_changes)
  assert.deepEqual(actual.markdownDiffLines, expected.markdown_diff_lines)
  assert.deepEqual(actual.entries.map(toPyEntry), expected.entries)
})
