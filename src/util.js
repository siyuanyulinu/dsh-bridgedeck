// 通用小工具：与 DSH 无关的纯函数，便于单测。
import crypto from 'node:crypto'

/** 生成任务 ID：bd-<时间倒序 base36>-<随机 6>，字典序≈时间序，便于排库。 */
export function newTaskId(now = Date.now()) {
  const stamp = Math.floor(now / 1000).toString(36).padStart(9, '0')
  const rand = crypto.randomBytes(3).toString('hex')
  return `bd-${stamp}-${rand}`
}

export function nowIso(clock = Date.now) {
  return new Date(clock()).toISOString()
}

/** 安全 JSON：循环引用/大对象都不至于抛到调用方。 */
export function safeJson(value, maxLen = 200_000) {
  try {
    const text = JSON.stringify(value)
    if (text === undefined) return 'null'
    return text.length > maxLen ? text.slice(0, maxLen) + '…' : text
  } catch {
    return '"[unserializable]"'
  }
}

/** 常量时间比较，避免 token 侧信道。 */
export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest()
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest()
  return crypto.timingSafeEqual(ha, hb)
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const i = Math.trunc(n)
  if (i < min) return min
  if (i > max) return max
  return i
}

export function truncate(text, max = 4000) {
  const s = typeof text === 'string' ? text : String(text ?? '')
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** 只接受绝对路径并做规范化；非绝对路径返回 null。 */
export function normalizeAbsPath(input) {
  if (typeof input !== 'string' || !input.trim()) return null
  const raw = input.trim()
  // Windows 盘符相对路径（C:foo）不是绝对路径，必须拒绝
  if (/^[a-zA-Z]:[^\\/]/.test(raw)) return null
  const isAbs = raw.startsWith('/') || raw.startsWith('\\\\') || /^[a-zA-Z]:[\\/]/.test(raw)
  if (!isAbs) return null
  return raw.replace(/[\\/]+$/, '') || raw
}

export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (ms <= 0) return resolve()
    const timer = setTimeout(resolve, ms)
    if (signal) {
      if (signal.aborted) { clearTimeout(timer); return resolve() }
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
    }
  })
}
