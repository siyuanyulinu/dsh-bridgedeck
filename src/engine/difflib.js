// Python difflib 的等价移植（SequenceMatcher + grouped opcodes + unified_diff）。
// 为什么要逐行对齐：`diff_engine.py` 的 Markdown 对比直接调 `difflib.unified_diff(..., n=2)`，
// P2 的验收要求"与原 Python 版等价"，所以这里必须产出**逐字符相同**的结果，
// 而不是"看起来差不多"的 diff。等价性由 tests/diff-py-fixtures 的对照测试守。
//
// 参照：CPython 3.11 Lib/difflib.py

const AUTOJUNK_MIN_LEN = 200 // autojunk 的启用阈值（len(b) >= 200）
const AUTOJUNK_POPULAR_DIVISOR = 100 // 某元素出现次数 >= b 长度的 1% 时算 junk

/** 与 Python 的 find_longest_match 等价（含 autojunk/isjunk 路径）。 */
class SequenceMatcher {
  constructor(a, b) {
    this.a = [...a]
    this.b = [...b]
    this.matchingBlocks = null
    this.opcodes = null
    this.fullbcount = null
    this.b2j = null
    this.bjunk = null
    this.bpopular = null
    this._chainB()
  }

  _chainB() {
    const b = this.b
    const b2j = new Map()
    for (let i = 0; i < b.length; i++) {
      const item = b[i]
      const list = b2j.get(item)
      if (list) list.push(i)
      else b2j.set(item, [i])
    }
    // 与 Python `__chain_b` 一致：autojunk 只在 len(b) >= 200 时生效，
    // 判定阈值是 n//100 + 1，出现次数**大于**该阈值才算 popular。
    if (b.length >= AUTOJUNK_MIN_LEN) {
      const ntest = Math.floor(b.length / AUTOJUNK_POPULAR_DIVISOR) + 1
      const popular = []
      for (const [item, idxs] of b2j) if (idxs.length > ntest) popular.push(item)
      for (const item of popular) b2j.delete(item)
    }
    this.b2j = b2j
    this.bjunk = new Set() // 不使用 isjunk：与 bridgedeck 的调用方式一致
  }

  /** @returns {{i:number,j:number,size:number}} */
  findLongestMatch(alo, ahi, blo, bhi) {
    const a = this.a
    const b = this.b
    const b2j = this.b2j
    let besti = alo
    let bestj = blo
    let bestsize = 0
    let j2len = new Map()
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map()
      const indices = b2j.get(a[i])
      if (indices) {
        for (const j of indices) {
          if (j < blo) continue
          if (j >= bhi) break
          const k = (j2len.get(j - 1) ?? 0) + 1
          newj2len.set(j, k)
          if (k > bestsize) {
            besti = i - k + 1
            bestj = j - k + 1
            bestsize = k
          }
        }
      }
      j2len = newj2len
    }
    // 与 Python 一致：向两侧扩展相邻的相等片段（无 isjunk 时 junk 集为空）
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti -= 1
      bestj -= 1
      bestsize += 1
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi
      && a[besti + bestsize] === b[bestj + bestsize]) {
      bestsize += 1
    }
    return { i: besti, j: bestj, size: bestsize }
  }

  getMatchingBlocks() {
    if (this.matchingBlocks) return this.matchingBlocks
    const la = this.a.length
    const lb = this.b.length
    const queue = [[0, la, 0, lb]]
    const blocks = []
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop()
      const m = this.findLongestMatch(alo, ahi, blo, bhi)
      if (m.size) {
        blocks.push(m)
        if (alo < m.i && blo < m.j) queue.push([alo, m.i, blo, m.j])
        if (m.i + m.size < ahi && m.j + m.size < bhi) queue.push([m.i + m.size, ahi, m.j + m.size, bhi])
      }
    }
    blocks.sort((x, y) => (x.i - y.i) || (x.j - y.j) || (x.size - y.size))
    // 合并相邻块
    let i1 = 0
    let j1 = 0
    let k1 = 0
    const nonAdjacent = []
    for (const block of blocks) {
      if (i1 + k1 === block.i && j1 + k1 === block.j) {
        k1 += block.size
      } else {
        if (k1) nonAdjacent.push({ i: i1, j: j1, size: k1 })
        i1 = block.i
        j1 = block.j
        k1 = block.size
      }
    }
    if (k1) nonAdjacent.push({ i: i1, j: j1, size: k1 })
    nonAdjacent.push({ i: la, j: lb, size: 0 })
    this.matchingBlocks = nonAdjacent
    return nonAdjacent
  }

  getOpcodes() {
    if (this.opcodes) return this.opcodes
    let i = 0
    let j = 0
    const answer = []
    for (const block of this.getMatchingBlocks()) {
      let tag = ''
      if (i < block.i && j < block.j) tag = 'replace'
      else if (i < block.i) tag = 'delete'
      else if (j < block.j) tag = 'insert'
      if (tag) answer.push({ tag, i1: i, i2: block.i, j1: j, j2: block.j })
      i = block.i + block.size
      j = block.j + block.size
      if (block.size) answer.push({ tag: 'equal', i1: block.i, i2: i, j1: block.j, j2: j })
    }
    this.opcodes = answer
    return answer
  }

  /** 与 difflib.get_grouped_opcodes(n) 等价（复制 code，避免污染缓存）。 */
  getGroupedOpcodes(n = 3) {
    let codes = this.getOpcodes().map((code) => ({ ...code }))
    if (!codes.length) codes = [{ tag: 'equal', i1: 0, i2: 1, j1: 0, j2: 1 }]
    if (codes[0].tag === 'equal') {
      const first = codes[0]
      codes[0] = { ...first, i1: Math.max(first.i1, first.i2 - n), j1: Math.max(first.j1, first.j2 - n) }
    }
    if (codes[codes.length - 1].tag === 'equal') {
      const last = codes[codes.length - 1]
      codes[codes.length - 1] = { ...last, i2: Math.min(last.i2, last.i1 + n), j2: Math.min(last.j2, last.j1 + n) }
    }
    const nn = n + n
    const groups = []
    let group = []
    for (let index = 0; index < codes.length; index++) {
      const code = codes[index]
      if (code.tag === 'equal' && code.i2 - code.i1 > nn) {
        group.push({ ...code, i2: Math.min(code.i2, code.i1 + n), j2: Math.min(code.j2, code.j1 + n) })
        if (group.length) groups.push(group)
        group = []
        codes[index] = { ...code, i1: Math.max(code.i1, code.i2 - n), j1: Math.max(code.j1, code.j2 - n) }
      }
      group.push(codes[index])
    }
    if (group.length && !(group.length === 1 && group[0].tag === 'equal')) groups.push(group)
    return groups
  }
}

/** 与 Python 的 f-string 里 ``{value!r}`` 等价的 Python repr；只覆盖标量。 */
export function pyRepr(value) {
  if (value === null || value === undefined) return 'None'
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return String(value)
    return String(value)
  }
  if (typeof value === 'string') {
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
    const escaped = value
      .replace(/\\/g, '\\\\')
      .replace(new RegExp(quote, 'g'), `\\${quote}`)
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t')
    return `${quote}${escaped}${quote}`
  }
  return String(value)
}

/** 与 Python ``round(x, digits)`` 对齐的舍入（四舍六入五取偶）。 */
export function pyRound(value, digits) {
  if (!Number.isFinite(value)) return value
  const factor = 10 ** digits
  const scaled = value * factor
  const floor = Math.floor(scaled)
  const diff = scaled - floor
  let n
  if (diff > 0.5) n = floor + 1
  else if (diff < 0.5) n = floor
  else n = floor % 2 === 0 ? floor : floor + 1
  return n / factor
}

/**
 * 与 `difflib.unified_diff(a, b, fromfile, tofile, lineterm='', n=n)` 等价。
 * @param {string[]} a
 * @param {string[]} b
 * @param {{fromFile?:string,toFile?:string,fromDate?:string,toDate?:string,n?:number,lineterm?:string}} opts
 * @returns {string[]} 逐行结果（与 Python 的 list 相同）
 */
export function unifiedDiff(a, b, opts = {}) {
  const {
    fromFile = '', toFile = '', fromDate = '', toDate = '',
    n = 3, lineterm = '\n',
  } = opts
  const aLines = [...a]
  const bLines = [...b]
  const started = false
  const lines = []
  const range = (start, stop) => {
    // 与 difflib._format_range_unified 一致：长度为 0 时起点回退一格（0,0 而不是 1,0）
    let beginning = start + 1
    const length = stop - start
    if (length === 1) return String(beginning)
    if (!length) beginning -= 1
    return `${beginning},${length}`
  }
  const matcher = new SequenceMatcher(aLines, bLines)
  for (const group of matcher.getGroupedOpcodes(n)) {
    if (!started) {
      const from = fromDate ? `${fromFile}\t${fromDate}` : fromFile
      const to = toDate ? `${toFile}\t${toDate}` : toFile
      lines.push(`--- ${from}${lineterm}`)
      lines.push(`+++ ${to}${lineterm}`)
    }
    const first = group[0]
    const last = group[group.length - 1]
    lines.push(`@@ -${range(first.i1, last.i2)} +${range(first.j1, last.j2)} @@${lineterm}`)
    for (const code of group) {
      const tag = code.tag
      if (tag === 'equal') {
        for (let k = code.i1; k < code.i2; k++) lines.push(` ${aLines[k]}${lineterm}`)
        continue
      }
      if (tag === 'replace' || tag === 'delete') {
        for (let k = code.i1; k < code.i2; k++) lines.push(`-${aLines[k]}${lineterm}`)
      }
      if (tag === 'replace' || tag === 'insert') {
        for (let k = code.j1; k < code.j2; k++) lines.push(`+${bLines[k]}${lineterm}`)
      }
    }
  }
  return lines
}

export { SequenceMatcher }
