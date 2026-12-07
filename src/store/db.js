// 独立存储：node:sqlite（默认）+ JSON 文件存储（缺 sqlite 时自动降级）。
// 只存本插件自己的东西，绝不碰 DSH 自己的 session/存储。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { safeJson, nowIso } from '../util.js'

// node:sqlite 用 require 加载，缺它时能被上层捕获并降级
const require = createRequire(import.meta.url)

const TASK_FIELDS = [
  ['id', 'id'],
  ['title', 'title'],
  ['prompt', 'prompt'],
  ['status', 'status'],
  ['project', 'project'],
  ['parentTaskId', 'parent_task_id'],
  ['model', 'model'],
  ['targetCwd', 'target_cwd'],
  ['sessionId', 'session_id'],
  ['source', 'source'],
  ['createdAt', 'created_at'],
  ['startedAt', 'started_at'],
  ['endedAt', 'ended_at'],
  ['resultMd', 'result_md'],
  ['resultJson', 'result_json'],
  ['error', 'error'],
]

function rowToTask(row) {
  if (!row) return null
  /** @type {Record<string, any>} */
  const task = {}
  for (const [camel, snake] of TASK_FIELDS) task[camel] = row[snake] ?? null
  return task
}

function rowToRule(row) {
  let threshold
  try { threshold = JSON.parse(row.threshold) } catch { threshold = row.threshold }
  return {
    id: row.id,
    project: row.project,
    name: row.name,
    metricPath: row.metric_path,
    operator: row.operator,
    threshold,
    severity: row.severity,
    enabled: Number(row.enabled) !== 0,
    createdAt: row.created_at ?? null,
  }
}

export function openStore({ file, engine = 'auto', logger = console } = {}) {
  if (!file) throw new Error('openStore: 缺少 file')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let store = null
  if (engine === 'json') {
    store = openJsonStore(file)
    store.engine = 'json'
    return store
  }
  try {
    store = openSqliteStore(file)
    store.engine = 'sqlite'
  } catch (error) {
    if (engine === 'sqlite') throw error
    logger.warn?.(`[dsh-bridgedeck] node:sqlite 不可用，降级 JSON 存储：${error?.message ?? error}`)
    store = openJsonStore(file)
    store.engine = 'json'
  }
  return store
}

function openSqliteStore(file) {
  // 延迟 require，缺 sqlite 时能被上层捕获并降级
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, title TEXT, prompt TEXT, status TEXT,
      project TEXT, parent_task_id TEXT, model TEXT,
      target_cwd TEXT, session_id TEXT, source TEXT,
      created_at TEXT, started_at TEXT, ended_at TEXT,
      result_md TEXT, result_json TEXT, error TEXT
    );
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, data TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, seq);
    CREATE TABLE IF NOT EXISTS rules (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL,
      metric_path TEXT NOT NULL, operator TEXT NOT NULL, threshold TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'error', enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT
    );
  `)
  // P1 的库没有 project/parent_task_id 列：老库原地补列（幂等）
  for (const [column, ddl] of [['project', 'TEXT'], ['parent_task_id', 'TEXT'], ['model', 'TEXT']]) {
    try {
      const exists = db.prepare('PRAGMA table_info(tasks)').all().some((row) => row.name === column)
      if (!exists) db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${ddl}`)
    } catch { /* 列已存在或不允许改：忽略 */ }
  }
  let fts = true
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(id UNINDEXED, title, prompt, result_md, tokenize='unicode61')")
  } catch {
    fts = false
  }

  const insertTask = db.prepare(`INSERT INTO tasks (${TASK_FIELDS.map(([, s]) => s).join(',')})
    VALUES (${TASK_FIELDS.map(() => '?').join(',')})`)
  const patchStmt = new Map(
    TASK_FIELDS.map(([camel, snake]) => [camel, db.prepare(`UPDATE tasks SET ${snake} = ? WHERE id = ?`)]),
  )

  const upsertFts = fts
    ? db.prepare('INSERT OR REPLACE INTO tasks_fts (id, title, prompt, result_md) VALUES (?, ?, ?, ?)')
    : null
  const deleteFts = fts ? db.prepare('DELETE FROM tasks_fts WHERE id = ?') : null

  return {
    file,
    fts,
    createTask(task) {
      insertTask.run(
        task.id, task.title ?? '', task.prompt ?? '', task.status ?? 'queued',
        task.project ?? null, task.parentTaskId ?? null, task.model ?? null,
        task.targetCwd ?? null, task.sessionId ?? null, task.source ?? null,
        task.createdAt, null, null, null, null, null,
      )
      if (upsertFts) upsertFts.run(task.id, task.title ?? '', task.prompt ?? '', '')
      return this.getTask(task.id)
    },
    updateTask(id, patch) {
      for (const [key, stmt] of patchStmt) {
        if (!(key in patch)) continue
        stmt.run(patch[key] ?? null, id)
      }
      if (upsertFts && ('title' in patch || 'prompt' in patch || 'resultMd' in patch)) {
        const row = db.prepare('SELECT title, prompt, result_md FROM tasks WHERE id = ?').get(id)
        if (row) upsertFts.run(id, row.title ?? '', row.prompt ?? '', row.result_md ?? '')
      }
      return this.getTask(id)
    },
    getTask(id) {
      return rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id))
    },
    listTasks({ limit = 50, status = null } = {}) {
      const rows = status
        ? db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
        : db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?').all(limit)
      return rows.map(rowToTask)
    },
    /** 某个项目最近的任务（门禁/指标演化用），时间倒序。 */
    listTasksByProject(project, { limit = 20, onlyWithResult = false } = {}) {
      const rows = onlyWithResult
        ? db.prepare('SELECT * FROM tasks WHERE lower(trim(project)) = lower(trim(?)) AND result_json IS NOT NULL ORDER BY created_at DESC LIMIT ?').all(project ?? '', limit)
        : db.prepare('SELECT * FROM tasks WHERE lower(trim(project)) = lower(trim(?)) ORDER BY created_at DESC LIMIT ?').all(project ?? '', limit)
      return rows.map(rowToTask)
    },
    /** 全部任务（血缘/统计用），时间倒序。 */
    allTasks({ limit = 500 } = {}) {
      return db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?').all(limit).map(rowToTask)
    },
    /** 项目列表（带任务数），控制台用。 */
    listProjects() {
      return db.prepare(`SELECT COALESCE(project, '') AS project, COUNT(*) AS count, MAX(created_at) AS lastAt
        FROM tasks GROUP BY COALESCE(project, '') ORDER BY lastAt DESC`).all()
        .map((row) => ({ project: row.project, count: Number(row.count), lastAt: row.lastAt }))
    },
    // ------------------------------------------------------------------ rules
    saveRule(rule) {
      db.prepare(`INSERT INTO rules (id, project, name, metric_path, operator, threshold, severity, enabled, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET project=excluded.project, name=excluded.name,
          metric_path=excluded.metric_path, operator=excluded.operator, threshold=excluded.threshold,
          severity=excluded.severity, enabled=excluded.enabled`)
        .run(rule.id, rule.project, rule.name, rule.metricPath, rule.operator,
          JSON.stringify(rule.threshold), rule.severity ?? 'error', rule.enabled === false ? 0 : 1,
          rule.createdAt ?? nowIso())
      return this.getRule(rule.id)
    },
    getRule(id) {
      const row = db.prepare('SELECT * FROM rules WHERE id = ?').get(id)
      return row ? rowToRule(row) : null
    },
    listRules(project = null) {
      const rows = project
        ? db.prepare('SELECT * FROM rules WHERE lower(trim(project)) = lower(trim(?)) ORDER BY created_at ASC').all(project)
        : db.prepare('SELECT * FROM rules ORDER BY created_at ASC').all()
      return rows.map(rowToRule)
    },
    deleteRule(id) {
      return Number(db.prepare('DELETE FROM rules WHERE id = ?').run(id).changes) > 0
    },
    appendEvent(taskId, kind, data) {
      const at = nowIso()
      const info = db.prepare('INSERT INTO events (task_id, at, kind, data) VALUES (?, ?, ?, ?)')
        .run(taskId, at, kind, safeJson(data))
      return { seq: Number(info.lastInsertRowid), taskId, at, kind, data }
    },
    listEvents(taskId, { since = 0, limit = 2000 } = {}) {
      return db.prepare('SELECT seq, task_id, at, kind, data FROM events WHERE task_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
        .all(taskId, since, limit)
        .map((r) => ({ seq: Number(r.seq), taskId: r.task_id, at: r.at, kind: r.kind, data: parseData(r.data) }))
    },
    search(q, limit = 20) {
      const text = String(q ?? '').trim()
      if (!text) return []
      if (fts) {
        try {
          const rows = db.prepare(`
            SELECT t.* FROM tasks_fts f JOIN tasks t ON t.id = f.id
            WHERE tasks_fts MATCH ? ORDER BY rank LIMIT ?`).all(ftsQuery(text), limit)
          if (rows.length) return rows.map(rowToTask)
        } catch { /* 查询语法问题 → 退回 LIKE */ }
      }
      const like = `%${text}%`
      return db.prepare('SELECT * FROM tasks WHERE title LIKE ? OR prompt LIKE ? OR result_md LIKE ? ORDER BY created_at DESC LIMIT ?')
        .all(like, like, like, limit).map(rowToTask)
    },
    removeTask(id) {
      if (deleteFts) deleteFts.run(id)
      db.prepare('DELETE FROM events WHERE task_id = ?').run(id)
      db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
    },
    close() {
      try { db.close() } catch { /* 已关闭 */ }
    },
  }
}

/** FTS5 查询串：把用户输入拆词并加引号，避免 NEAR/OR 之类的语法注入。 */
function ftsQuery(text) {
  const tokens = text.split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, '""')}"`)
  return tokens.length ? tokens.join(' AND ') : `"${text}"`
}

function parseData(raw) {
  if (raw === null || raw === undefined) return null
  try { return JSON.parse(raw) } catch { return raw }
}

function openJsonStore(file) {
  const jsonFile = `${file}.json`
  let state = { tasks: {}, events: [], rules: {}, nextSeq: 1 }
  try { state = JSON.parse(fs.readFileSync(jsonFile, 'utf8')) } catch { /* 首次 */ }
  if (!state.rules) state.rules = {}
  const flush = () => {
    const tmp = `${jsonFile}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(state))
    fs.renameSync(tmp, jsonFile)
  }
  const sorted = (list) => [...list].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
  return {
    file: jsonFile,
    fts: false,
    createTask(task) {
      state.tasks[task.id] = { ...task, createdAt: task.createdAt ?? nowIso(), status: task.status ?? 'queued' }
      flush()
      return this.getTask(task.id)
    },
    updateTask(id, patch) {
      if (state.tasks[id]) { Object.assign(state.tasks[id], patch); flush() }
      return this.getTask(id)
    },
    getTask(id) { return state.tasks[id] ? { ...state.tasks[id] } : null },
    listTasks({ limit = 50, status = null } = {}) {
      return sorted(Object.values(state.tasks))
        .filter((t) => !status || t.status === status)
        .slice(0, limit)
    },
    listTasksByProject(project, { limit = 20, onlyWithResult = false } = {}) {
      const key = String(project ?? '').trim().toLowerCase()
      return sorted(Object.values(state.tasks))
        .filter((t) => String(t.project ?? '').trim().toLowerCase() === key && (!onlyWithResult || t.resultJson != null))
        .slice(0, limit)
    },
    allTasks({ limit = 500 } = {}) { return sorted(Object.values(state.tasks)).slice(0, limit) },
    listProjects() {
      const map = new Map()
      for (const task of Object.values(state.tasks)) {
        const key = task.project ?? ''
        const entry = map.get(key) ?? { project: key, count: 0, lastAt: null }
        entry.count += 1
        if (!entry.lastAt || String(task.createdAt) > String(entry.lastAt)) entry.lastAt = task.createdAt
        map.set(key, entry)
      }
      return [...map.values()].sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)))
    },
    saveRule(rule) {
      state.rules[rule.id] = { ...rule, enabled: rule.enabled !== false, createdAt: rule.createdAt ?? nowIso() }
      flush()
      return this.getRule(rule.id)
    },
    getRule(id) { return state.rules[id] ? { ...state.rules[id] } : null },
    listRules(project = null) {
      const all = Object.values(state.rules)
      const key = project === null ? null : String(project ?? '').trim().toLowerCase()
      return all
        .filter((rule) => key === null || String(rule.project ?? '').trim().toLowerCase() === key)
        .map((rule) => ({ ...rule }))
    },
    deleteRule(id) {
      if (!state.rules[id]) return false
      delete state.rules[id]
      flush()
      return true
    },
    appendEvent(taskId, kind, data) {
      const ev = { seq: state.nextSeq++, taskId, at: nowIso(), kind, data }
      state.events.push(ev)
      flush()
      return ev
    },
    listEvents(taskId, { since = 0, limit = 2000 } = {}) {
      return state.events.filter((e) => e.taskId === taskId && e.seq > since).slice(0, limit)
    },
    search(q, limit = 20) {
      const text = String(q ?? '').trim().toLowerCase()
      if (!text) return []
      return Object.values(state.tasks).filter((t) =>
        `${t.title ?? ''}\n${t.prompt ?? ''}\n${t.resultMd ?? ''}`.toLowerCase().includes(text)).slice(0, limit)
    },
    removeTask(id) {
      delete state.tasks[id]
      state.events = state.events.filter((e) => e.taskId !== id)
      flush()
    },
    close() { flush() },
  }
}
