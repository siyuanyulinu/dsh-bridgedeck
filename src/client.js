// dsh-bridgedeck 控制台前端（Client 模块，浏览器侧）— 方案 A · 晨雾极简。
//
// 注册形态（依据本机 0.2.2-rc.5 的真实用法）：
//   main 独占面板     → ctx.slots.inject('main', function*(){ yield ctx.slots.register({name:'main',key:'bridgedeck',…}, Panel) })
//   侧边栏入口        → ctx.slots.inject('sidebar.panellist', …)         （官方 Plugins 页同款）
//   设置页配置区      → ctx.slots.inject('settings.section', …)
// 数据来源：同源相对路径 `bridgedeck/api/…`（桌面版页面在 dsh-app://app/，Electron 会转发给 Host）。
//
// 设计原则（Operate 模式 · 晨雾极简）：
//   * 去掉四处套盒子的卡片堆砌：顶部用横贯统计条（hairline 分隔），正文铺通透无框表格与宽松行高。
//   * 只用宿主语义令牌（--dsw-alias-*）与低透明语义色阶，亮/暗主题自然融合；不 import 宿主 UI 包，不写 DOM。
//   * 严守无障碍与交互底线：保留可见键盘焦点、aria-label / aria-live、tabular-nums、spellCheck={false}。
//   * 只读观测 + 规则管理 + 设置；不提供派单/取消（派单统一走带 Bearer token 的 51688）。
window.__ModuleLoader__.load({
  id: 'dsh-bridgedeck',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const Fragment = React.Fragment ?? 'div'
    const PANEL_ID = 'bridgedeck'
    const API_BASE = 'bridgedeck/api'

    // ---------------------------------------------------------------- 晨雾极简令牌
    const C = {
      surface: 'var(--dsw-alias-bg-base, #ffffff)',
      subtle: 'var(--dsw-alias-bg-subtle, #f6f8fa)',
      text: 'var(--dsw-alias-text-primary, #181c20)',
      dim: 'var(--dsw-alias-text-secondary, #59636e)',
      faint: 'var(--dsw-alias-text-secondary, #818b98)',
      border: 'var(--dsw-alias-border-subtle, #eaecef)',
      borderSoft: 'var(--dsw-alias-border-subtle, #f0f2f5)',
      accent: 'var(--dsw-alias-accent, #2563eb)',
      accentSoft: 'rgba(37, 99, 235, 0.08)',
      danger: 'var(--dsw-alias-danger, #dc2626)',
      dangerSoft: 'rgba(220, 38, 38, 0.08)',
      success: 'var(--dsw-alias-success, #16a34a)',
      successSoft: 'rgba(22, 163, 74, 0.09)',
      warn: 'var(--dsw-alias-warning, #b45309)',
      warnSoft: 'rgba(180, 83, 9, 0.09)',
      dimSoft: 'rgba(89, 99, 110, 0.09)',
    }

    const MONO = 'var(--dsh-font-family-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)'

    const S = {
      root: {
        display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0,
        color: C.text, background: C.surface,
        fontSize: 'var(--dsh-content-font-size, 13px)',
        lineHeight: 1.55,
      },
      topbar: {
        flex: '0 0 auto',
        background: C.subtle,
        borderBottom: `1px solid ${C.border}`,
        padding: '10px 24px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
        flexWrap: 'wrap',
      },
      topbarLeft: {
        display: 'flex', alignItems: 'center', gap: 18, minWidth: 0, flexWrap: 'wrap',
      },
      navBrand: {
        fontSize: 13.5, fontWeight: 600, letterSpacing: '-0.01em',
        color: C.text, whiteSpace: 'nowrap',
      },
      nav: {
        display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap',
      },
      navItem: (active) => ({
        display: 'inline-flex', alignItems: 'center', gap: 6,
        border: 0, cursor: 'pointer', whiteSpace: 'nowrap',
        padding: '6px 11px', borderRadius: 7, fontSize: 12.5,
        background: active ? C.surface : 'transparent',
        color: active ? C.text : C.dim,
        fontWeight: active ? 600 : 400,
        boxShadow: active ? '0 1px 2px rgba(24, 28, 32, 0.06)' : 'none',
        transition: 'background 150ms ease, color 150ms ease',
      }),
      navDot: (active) => ({
        width: 5, height: 5, borderRadius: 99, flexShrink: 0,
        background: active ? C.accent : 'transparent',
      }),
      topbarRight: {
        display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0,
      },
      main: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, background: C.surface },
      sub: { fontSize: 12, color: C.faint },
      body: { padding: '22px 28px 36px', overflowY: 'auto', overflowX: 'hidden', minHeight: 0, flex: 1, boxSizing: 'border-box' },
      row: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
      // 横贯统计条（无卡片套盒，纯 hairline 分隔）
      strip: {
        display: 'flex', flexWrap: 'wrap',
        borderTop: `1px solid ${C.border}`,
        borderBottom: `1px solid ${C.border}`,
        padding: '14px 0',
        marginBottom: 24,
      },
      stripItem: (idx) => ({
        flex: '1 1 150px', minWidth: 0,
        paddingLeft: idx === 0 ? 0 : 20,
        paddingRight: 16,
        borderLeft: idx === 0 ? 0 : `1px solid ${C.border}`,
      }),
      stripLabel: { fontSize: 12, color: C.dim, marginBottom: 4 },
      stripValue: {
        fontSize: 24, fontWeight: 600, lineHeight: 1.2,
        letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums',
      },
      stripHint: { fontSize: 11.5, color: C.faint, marginTop: 4 },
      // 通透无外框表格
      tableWrap: { width: '100%', overflowX: 'auto' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 },
      th: {
        textAlign: 'left', color: C.dim, fontWeight: 500, fontSize: 11.5,
        borderBottom: `1px solid ${C.border}`,
        padding: '8px 10px', whiteSpace: 'nowrap',
      },
      td: {
        borderBottom: `1px solid ${C.borderSoft}`,
        padding: '10px 10px', verticalAlign: 'middle',
        fontVariantNumeric: 'tabular-nums',
      },
      code: {
        fontFamily: MONO, fontSize: 12,
        background: C.subtle, color: C.text,
        padding: '2px 6px', borderRadius: 5,
      },
      codeBox: {
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        overflow: 'hidden',
        background: C.subtle,
      },
      codeHead: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
        padding: '7px 12px',
        borderBottom: `1px solid ${C.border}`,
        background: C.surface,
        fontSize: 11.5, color: C.dim,
      },
      pre: {
        fontFamily: MONO,
        background: C.subtle,
        padding: '11px 14px',
        overflowX: 'auto',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontSize: 12, lineHeight: 1.6, margin: 0,
      },
      textarea: {
        fontFamily: MONO,
        background: C.surface, color: C.text,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        padding: '10px 12px',
        width: '100%', boxSizing: 'border-box',
        minHeight: 96, resize: 'vertical',
        fontSize: 12, lineHeight: 1.6,
      },
      btn: {
        border: `1px solid ${C.border}`,
        background: C.surface, color: C.text,
        borderRadius: 7, padding: '5px 12px',
        cursor: 'pointer', fontSize: 12, fontWeight: 500,
        transition: 'background 150ms ease, border-color 150ms ease',
      },
      btnPrimary: {
        border: `1px solid ${C.accent}`,
        background: C.accent, color: '#ffffff',
        borderRadius: 7, padding: '5px 13px',
        cursor: 'pointer', fontSize: 12, fontWeight: 500,
      },
      input: {
        border: `1px solid ${C.border}`,
        borderRadius: 7, padding: '6px 10px',
        fontSize: 12.5, background: C.surface, color: C.text,
        minWidth: 180, maxWidth: '100%', boxSizing: 'border-box',
      },
      pill: (tone) => {
        const map = {
          ok: [C.success, C.successSoft],
          error: [C.danger, C.dangerSoft],
          warn: [C.warn, C.warnSoft],
          accent: [C.accent, C.accentSoft],
          dim: [C.dim, C.dimSoft],
        }
        const [fg, bg] = map[tone] ?? map.dim
        return {
          display: 'inline-flex', alignItems: 'center', gap: 4,
          padding: '2px 8px', borderRadius: 999,
          fontSize: 11.5, fontWeight: 500, lineHeight: 1.4,
          color: fg, background: bg, whiteSpace: 'nowrap',
        }
      },
      // 柔和轻提示（无侧边彩条）
      notice: {
        borderRadius: 8,
        padding: '10px 14px',
        background: C.subtle,
        color: C.dim,
        fontSize: 12.5, lineHeight: 1.65,
      },
      muted: { color: C.dim },
      err: {
        color: C.danger, background: C.dangerSoft,
        borderRadius: 8, padding: '10px 14px', fontSize: 12.5,
      },
    }

    // ---------------------------------------------------------------- 数据
    function apiUrl(path) {
      return `${API_BASE}/${String(path).replace(/^\/+/, '')}`
    }

    async function request(path, options) {
      const res = await fetch(apiUrl(path), {
        headers: { accept: 'application/json', ...(options?.body ? { 'content-type': 'application/json' } : {}) },
        method: options?.body ? 'POST' : 'GET',
        body: options?.body ? JSON.stringify(options.body) : undefined,
      })
      const text = await res.text()
      let payload = null
      try { payload = text ? JSON.parse(text) : null } catch { payload = { raw: text } }
      if (!res.ok) {
        const message = payload?.error?.message ?? `HTTP ${res.status}`
        const error = new Error(message)
        error.code = payload?.error?.code
        throw error
      }
      return payload
    }

    /** 极简数据钩子：切换视图时清空旧数据防串台，手动刷新保留当前视图；组件卸载后不再 setState。 */
    function useApi(loader, deps) {
      const depsKey = JSON.stringify(deps ?? [])
      const [state, setState] = React.useState({ loading: true, data: null, error: null, key: depsKey })
      const [tick, setTick] = React.useState(0)
      React.useEffect(() => {
        let alive = true
        setState((prev) => ({
          loading: true,
          data: prev.key === depsKey ? prev.data : null,
          error: null,
          key: depsKey,
        }))
        Promise.resolve()
          .then(() => loader())
          .then((data) => { if (alive) setState({ loading: false, data, error: null, key: depsKey }) })
          .catch((error) => { if (alive) setState({ loading: false, data: null, error, key: depsKey }) })
        return () => { alive = false }
      }, [depsKey, tick])
      const visibleData = state.key === depsKey ? state.data : null
      const visibleError = state.key === depsKey ? state.error : null
      return { loading: state.loading, data: visibleData, error: visibleError, refresh: () => setTick((value) => value + 1) }
    }

    // ------------------------------------------------------------ 基础组件
    const tint = (tone) => (tone === 'error' ? C.danger : tone === 'warn' ? C.warn : tone === 'ok' ? C.success : C.dim)

    function StatusDot({ status }) {
      const tone = status === 'succeeded' ? 'ok'
        : status === 'failed' || status === 'timeout' ? 'error'
          : status === 'cancelled' ? 'warn'
            : status === 'running' ? 'accent' : 'dim'
      return h('span', { style: S.pill(tone) }, `● ${status ?? '未知'}`)
    }

    function Pill({ tone = 'dim', children }) {
      return h('span', { style: S.pill(tone) }, children)
    }

    function MetricStrip({ items }) {
      return h('div', { style: S.strip },
        ...items.map((item, idx) => h('div', { key: item.title, style: S.stripItem(idx) },
          h('div', { style: S.stripLabel }, item.title),
          h('div', {
            style: {
              ...S.stripValue,
              ...(item.compact ? { fontSize: 15.5, lineHeight: 1.45, fontFamily: MONO, wordBreak: 'break-all' } : {}),
              ...(item.tone ? { color: tint(item.tone) } : {}),
            },
          }, item.value ?? '—'),
          item.hint ? h('div', { style: S.stripHint }, item.hint) : null)))
    }

    function Empty({ children }) {
      return h('div', {
        style: {
          ...S.muted, padding: '20px 12px',
          borderRadius: 8, background: C.subtle,
          fontSize: 12.5,
        },
      }, children)
    }

    function ErrorBox({ error }) {
      if (!error) return null
      return h('div', { style: S.err, role: 'alert' }, `读取失败：${error.message ?? error}`)
    }

    function Table({ columns, rows, empty = '暂无数据' }) {
      if (!rows || !rows.length) return h(Empty, null, empty)
      return h('div', { style: S.tableWrap },
        h('table', { style: S.table },
          h('thead', null, h('tr', null, columns.map((column) => h('th', {
            key: column.key,
            style: column.align === 'right' ? { ...S.th, textAlign: 'right' } : S.th,
          }, column.title)))),
          h('tbody', null, rows.map((row, index) => h('tr', { key: row.id ?? index },
            columns.map((column) => {
              const base = index === rows.length - 1 ? { ...S.td, borderBottom: 0 } : S.td
              const style = column.align === 'right' ? { ...base, textAlign: 'right' } : base
              return h('td', { key: column.key, style }, column.render ? column.render(row) : row[column.key])
            }))))))
    }

    function Section({ title, hint, children }) {
      return h('section', { style: { marginBottom: 24 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, marginBottom: 10 } },
          h('h2', { style: { fontSize: 13.5, fontWeight: 600, margin: 0 } }, title),
          hint ? h('span', { style: { fontSize: 12, color: C.faint } }, hint) : null),
        children)
    }

    async function copyText(text, say) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
          say('已复制')
          return
        }
      } catch { /* 落到下面的提示 */ }
      say('复制失败，请手动选中复制')
    }

    function CopyButton({ text, hint }) {
      const [said, setSaid] = React.useState('')
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
        h('button', {
          type: 'button',
          style: { ...S.btn, padding: '3px 10px', fontSize: 11.5 },
          onClick: () => copyText(text, setSaid),
        }, said || (hint ?? '复制')),
        said ? h('span', { 'aria-live': 'polite', style: { position: 'absolute', width: 1, height: 1, overflow: 'hidden' } }, said) : null)
    }

    function CodeBlock({ label, text, copyHint }) {
      return h('div', { style: S.codeBox },
        h('div', { style: S.codeHead },
          h('span', null, label ?? '代码'),
          h(CopyButton, { text, hint: copyHint ?? '复制' })),
        h('pre', { style: S.pre }, text))
    }

    function DiffPre({ lines }) {
      return h('div', { style: S.codeBox },
        h('pre', { style: { ...S.pre, padding: '8px 0' } },
          lines.map((line, idx) => {
            const isAdd = line.startsWith('+') && !line.startsWith('+++')
            const isDel = line.startsWith('-') && !line.startsWith('---')
            const isHunk = line.startsWith('@@')
            const style = {
              display: 'block', padding: '1px 14px',
              background: isAdd ? C.successSoft : isDel ? C.dangerSoft : isHunk ? C.accentSoft : 'transparent',
              color: isAdd ? C.success : isDel ? C.danger : isHunk ? C.accent : C.text,
            }
            return h('span', { key: idx, style }, line)
          })))
    }

    function SeriesChart({ points, anomalyIds, median }) {
      if (!points || points.length < 2) return null
      const values = points.map((p) => Number(p.value)).filter((v) => Number.isFinite(v))
      if (values.length < 2) return null
      const min = Math.min(...values)
      const max = Math.max(...values)
      const span = max - min || 1
      const W = 600
      const H = 96
      const padX = 20
      const padY = 16
      const coords = points.map((p, i) => {
        const x = padX + (i / (points.length - 1)) * (W - padX * 2)
        const y = padY + (1 - (Number(p.value) - min) / span) * (H - padY * 2)
        return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, taskId: p.taskId }
      })
      const d = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x},${c.y}`).join(' ')
      const bad = new Set(anomalyIds ?? [])
      const medY = Number.isFinite(Number(median))
        ? Math.round((padY + (1 - (Number(median) - min) / span) * (H - padY * 2)) * 10) / 10
        : null
      return h('div', { style: { borderBottom: `1px solid ${C.borderSoft}`, paddingBottom: 14, marginBottom: 22 } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: C.faint, marginBottom: 6 } },
          h('span', null, '指标趋势'),
          h('span', { style: { fontFamily: MONO } }, `范围 ${min} – ${max}`)),
        h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '指标跨轮演化趋势图', style: { width: '100%', height: 96, display: 'block' } },
          medY !== null ? h('line', { x1: padX, y1: medY, x2: W - padX, y2: medY, stroke: C.border, strokeDasharray: '4 4' }) : null,
          h('path', { d, fill: 'none', stroke: C.accent, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
          ...coords.map((c, i) => h('circle', {
            key: i, cx: c.x, cy: c.y, r: bad.has(c.taskId) ? 4.5 : 3.2,
            fill: bad.has(c.taskId) ? C.danger : C.surface,
            stroke: bad.has(c.taskId) ? C.danger : C.accent,
            strokeWidth: 2,
          }))))
    }

    // ------------------------------------------------------------ 七个视图
    // 1) 任务总览
    function OverviewView({ data, error }) {
      if (error) return h(ErrorBox, { error })
      if (!data) return h(Empty, null, '读取中…')
      const byStatus = data.tasks?.byStatus ?? {}
      const failCount = (byStatus.failed ?? 0) + (byStatus.timeout ?? 0)
      return h(Fragment, null,
        h(MetricStrip, {
          items: [
            { title: '任务总数', value: data.tasks?.total ?? 0, hint: `进行中 ${byStatus.running ?? 0} / 排队 ${byStatus.queued ?? 0}` },
            { title: '成功', value: byStatus.succeeded ?? 0, tone: 'ok' },
            { title: '失败/超时', value: failCount, tone: failCount > 0 ? 'error' : undefined },
            { title: '项目', value: (data.projects ?? []).length, hint: `规则 ${data.rules ?? 0} 条` },
          ],
        }),
        h(Section, { title: '最近派单', hint: '按时间倒序，最多 10 条' },
          h(Table, {
            columns: [
              { key: 'taskId', title: '任务', render: (row) => h('code', { style: S.code }, row.taskId) },
              { key: 'title', title: '标题', render: (row) => h('span', { style: { fontWeight: 500 } }, row.title) },
              { key: 'project', title: '项目', render: (row) => (row.project ? h(Pill, { tone: 'accent' }, row.project) : h('span', { style: S.muted }, '—')) },
              { key: 'model', title: '模型', render: (row) => (row.model ? h('code', { style: S.code }, row.model) : h('span', { style: S.muted }, '继承默认')) },
              { key: 'status', title: '状态', render: (row) => h(StatusDot, { status: row.status }) },
              { key: 'at', title: '时间', align: 'right', render: (row) => h('span', { style: S.muted }, shortTime(row.at)) },
            ],
            rows: data.recent ?? [],
          })),
        h(Section, { title: '项目分布' },
          h(Table, {
            columns: [
              { key: 'project', title: '项目', render: (row) => (row.project ? h(Pill, { tone: 'dim' }, row.project) : h('span', { style: S.muted }, '(未分组)')) },
              { key: 'count', title: '任务数', align: 'right' },
              { key: 'lastAt', title: '最近一次', align: 'right', render: (row) => h('span', { style: S.muted }, shortTime(row.lastAt)) },
            ],
            rows: data.projects ?? [],
            empty: '还没有派单记录',
          })))
    }

    // 2) 接入指引（只读观测 + 可复制模板）
    function AccessView({ data, error }) {
      if (error) return h(ErrorBox, { error })
      if (!data) return h(Empty, null, '读取中…')
      const health = data.health ?? {}
      const base = data.baseUrl
      const token = '<' + 'token' + '>'
      const mcpConfig = JSON.stringify({
        mcpServers: {
          'dsh-bridgedeck': {
            type: 'streamableHttp',
            url: `${base}/mcp`,
            headers: { Authorization: `Bearer ${token}` },
            timeout: 120000,
          },
        },
      }, null, 2)
      const curlDispatch = [
        `curl -s -X POST ${base}/api/dispatch \\`,
        `  -H "Authorization: Bearer ${token}" -H 'content-type: application/json' \\`,
        `  -d '{"prompt":"把 src/a.js 的 x 改成 y 并跑测试","project":"demo"}'`,
      ].join('\n')
      const curlWait = [
        `curl -s -X POST ${base}/api/wait/<task_id> \\`,
        `  -H "Authorization: Bearer ${token}" -H 'content-type: application/json' \\`,
        `  -d '{"timeout_ms":120000}'`,
      ].join('\n')
      return h(Fragment, null,
        h(MetricStrip, {
          items: [
            { title: '服务地址', value: `${health.host ?? '127.0.0.1'}:${health.port ?? '—'}`, compact: true },
            { title: '数据目录', value: shortPath(health.dataDir), compact: true },
            { title: '存储引擎', value: health.engines?.store ?? '—', hint: health.engines?.fts ? 'FTS5 已启用' : '无全文索引', compact: true },
            { title: '白名单目录', value: (health.targetCwdAllowlist ?? []).length },
          ],
        }),
        h(Section, { title: '本页只做观测', hint: '派单与取消统一走带 Bearer token 的 51688' },
          h('div', { style: S.notice },
            '控制台能看任务、跑门禁、改规则和设置；但不会替你派单 —— 同源页面没有鉴权，开放写操作等于给任何脚本一个驱动 agent 的入口。')),
        h(Section, { title: 'MCP 接入（推荐）', hint: 'token 在数据目录的 token 文件里' },
          h(CodeBlock, { label: 'mcp_config.json（Streamable HTTP）', text: mcpConfig, copyHint: '复制 MCP 配置' })),
        h(Section, { title: 'HTTP 降级：派单', hint: '不需要 MCP 客户端' },
          h(CodeBlock, { label: 'POST /api/dispatch', text: curlDispatch, copyHint: '复制 curl' })),
        h(Section, { title: 'HTTP 降级：等回执' },
          h(CodeBlock, { label: 'POST /api/wait/<task_id>', text: curlWait, copyHint: '复制 curl' })),
        h(Section, { title: '白名单' },
          (health.targetCwdAllowlist ?? []).length
            ? h(Table, {
              columns: [{ key: 'path', title: '目录', render: (row) => h('code', { style: S.code }, row.path) }],
              rows: health.targetCwdAllowlist.map((path) => ({ path })),
            })
            : h(Empty, null, '尚未配置：派单只能在受管沙箱里跑。到「设置 → BridgeDeck」里加目录。')))
    }

    // 3) 两轮 Diff
    function clipText(text, max) {
      const str = String(text ?? '')
      return str.length > max ? `${str.slice(0, max - 1)}…` : str
    }

    function DiffView({ data, error }) {
      if (error) return h(ErrorBox, { error })
      if (!data) return h(Empty, null, '读取中…')
      const picker = h(Section, { title: '选择两轮', hint: '左为较旧，右为较新' },
        h(TaskPicker, { tasks: data.tasks ?? [], onPick: data.onPick, left: data.left, right: data.right }))
      if (!data.result) {
        return h(Fragment, null,
          picker,
          h(Empty, null, '选好两轮后显示结构化差异与 Markdown 差异'))
      }
      const result = data.result
      const kindTone = (kind) => (kind === 'added' ? 'ok' : kind === 'removed' ? 'error' : 'accent')
      return h(Fragment, null,
        picker,
        h(MetricStrip, {
          items: [
            { title: '结构差异', value: result.totalChanges },
            { title: '新增', value: result.addedCount, tone: result.addedCount > 0 ? 'ok' : undefined },
            { title: '删除', value: result.removedCount, tone: result.removedCount > 0 ? 'error' : undefined },
            { title: '变更', value: result.changedCount, hint: `其中数值 ${result.numericChanges}` },
          ],
        }),
        h(Section, { title: `结构与数值差异（${result.leftId} → ${result.rightId}）` },
          h(Table, {
            columns: [
              { key: 'path', title: '路径', render: (row) => h('code', { style: S.code }, row.path) },
              { key: 'kind', title: '类型', render: (row) => h(Pill, { tone: kindTone(row.kind) }, row.kind) },
              { key: 'left', title: '左', align: 'right', render: (row) => valueText(row.left) },
              { key: 'right', title: '右', align: 'right', render: (row) => valueText(row.right) },
              {
                key: 'delta', title: 'Δ', align: 'right', render: (row) => (row.numericDelta === null || row.numericDelta === undefined
                  ? h('span', { style: S.muted }, '—')
                  : h('span', { style: { color: row.numericDelta > 0 ? C.success : C.danger, fontWeight: 500 } },
                    `${row.numericDelta > 0 ? '+' : ''}${row.numericDelta}${row.pctChange === null || row.pctChange === undefined ? '' : ` (${row.pctChange}%)`}`)),
              },
            ],
            rows: result.entries.slice(0, 200),
          })),
        h(Section, { title: 'Markdown 差异', hint: 'unified diff，上下文 2 行' },
          result.markdownDiffLines.length
            ? h(DiffPre, { lines: result.markdownDiffLines })
            : h(Empty, null, 'Markdown 无差异')))
    }

    function TaskPicker({ tasks, onPick, left, right }) {
      const [a, setA] = React.useState(left ?? '')
      const [b, setB] = React.useState(right ?? '')
      React.useEffect(() => {
        if (left !== undefined) setA(left ?? '')
        if (right !== undefined) setB(right ?? '')
      }, [left, right])
      const options = (tasks ?? []).map((task) => {
        const shortId = clipText(task.taskId, 26)
        const shortTitle = clipText(task.title ?? '', 36)
        const proj = task.project ? ` (${clipText(task.project, 16)})` : ''
        return h('option', { key: task.taskId, value: task.taskId },
          `${shortId} · ${shortTitle}${proj}`)
      })
      const selectStyle = {
        ...S.input,
        flex: '1 1 240px',
        minWidth: 0,
        maxWidth: '100%',
        width: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }
      return h('div', { style: { ...S.row, width: '100%', maxWidth: '100%', minWidth: 0 } },
        h('select', { 'aria-label': '选择较旧的任务', style: selectStyle, value: a, onChange: (event) => setA(event.target.value) },
          h('option', { value: '' }, '选择较旧的任务…'), options),
        h('span', { style: { ...S.muted, flexShrink: 0 }, 'aria-hidden': 'true' }, '→'),
        h('select', { 'aria-label': '选择较新的任务', style: selectStyle, value: b, onChange: (event) => setB(event.target.value) },
          h('option', { value: '' }, '选择较新的任务…'), options),
        h('button', { type: 'button', style: { ...S.btnPrimary, flexShrink: 0 }, onClick: () => a && b && onPick?.(a, b) }, '开始对比'))
    }

    // 4) 指标演化
    function SeriesView({ data, error }) {
      if (error) return h(ErrorBox, { error })
      if (!data) return h(Empty, null, '读取中…')
      const metrics = data.metrics ?? []
      if (!metrics.length) return h(Empty, null, '还没有可用的数值指标：需要至少 3 轮带结构化回执（resultJson）的派单')
      const current = data.current
      const anomalyList = current?.anomalies?.anomalies ?? []
      return h(Fragment, null,
        h(Section, { title: '指标', hint: '来自回执 JSON 的数值字段，出现 ≥3 次才列出' },
          h(Selector, { items: metrics.map((item) => ({ value: item.path, label: `${item.path}（${item.points} 点）` })), value: data.metricPath, onChange: data.onPick })),
        current
          ? h(Fragment, null,
            h(MetricStrip, {
              items: [
                { title: '最新值', value: current.stats?.last ?? '—', hint: `首值 ${current.stats?.first ?? '—'}` },
                { title: '变化', value: current.stats?.delta ?? '—', hint: current.stats?.pctChange === null || current.stats?.pctChange === undefined ? '' : `${current.stats.pctChange}%` },
                { title: '中位数 / MAD', value: `${current.stats?.median ?? '—'} / ${current.stats?.mad ?? '—'}` },
                { title: '异常点', value: anomalyList.length, hint: '|稳健 z| ≥ 3.5', tone: anomalyList.length > 0 ? 'error' : undefined },
              ],
            }),
            h(SeriesChart, { points: (current.series ?? []).slice(-30), anomalyIds: anomalyList.map((a) => a.taskId), median: current.stats?.median }),
            h(Section, { title: '序列' },
              h(Table, {
                columns: [
                  { key: 'taskId', title: '轮次', render: (row) => h('code', { style: S.code }, row.taskId) },
                  { key: 'timestamp', title: '时间', render: (row) => h('span', { style: S.muted }, shortTime(row.timestamp)) },
                  { key: 'value', title: '值', align: 'right', render: (row) => h('strong', { style: { fontWeight: 600 } }, String(row.value)) },
                ],
                rows: (current.series ?? []).slice(-30),
              })),
            h(Section, { title: '异常雷达' },
              anomalyList.length
                ? h(Table, {
                  columns: [
                    { key: 'taskId', title: '轮次', render: (row) => h('code', { style: S.code }, row.taskId) },
                    { key: 'value', title: '值', align: 'right' },
                    { key: 'z', title: 'z', align: 'right' },
                    { key: 'direction', title: '方向', render: (row) => (row.direction === 'up' ? '偏高' : '偏低') },
                    { key: 'severity', title: '级别', render: (row) => h(Pill, { tone: row.severity === 'error' ? 'error' : 'warn' }, row.severity) },
                  ],
                  rows: anomalyList,
                })
                : h(Empty, null, '本序列没有超过阈值的点')))
          : h(Empty, null, '选择上面的指标查看演化'))
    }

    function Selector({ items, value, onChange }) {
      return h('div', { style: { ...S.row, gap: 8 } },
        ...items.map((item) => {
          const active = item.value === value
          return h('button', {
            key: item.value,
            type: 'button',
            'aria-pressed': active ? 'true' : 'false',
            style: {
              ...S.btn,
              borderRadius: 999,
              padding: '5px 13px',
              borderColor: active ? C.accent : C.border,
              background: active ? C.accentSoft : C.surface,
              color: active ? C.accent : C.text,
              fontWeight: active ? 600 : 400,
            },
            onClick: () => onChange?.(item.value),
          }, item.label)
        }))
    }

    // 5) 回归门禁
    function GateView({ data, error }) {
      if (error) return h(ErrorBox, { error })
      if (!data) return h(Empty, null, '读取中…')
      const report = data.report
      const overallTone = (v) => (v === 'pass' ? 'ok' : v === 'fail' ? 'error' : v === 'warn' ? 'warn' : 'dim')
      return h(Fragment, null,
        h(Section, { title: '项目', hint: '规则按项目隔离' },
          (data.projects ?? []).filter((item) => item.project).length
            ? h(Selector, { items: data.projects.filter((item) => item.project).map((item) => ({ value: item.project, label: `${item.project}（${item.count}）` })), value: data.project, onChange: data.onPick })
            : h(Empty, null, '还没有带项目名的派单')),
        report
          ? h(Fragment, null,
            h(MetricStrip, {
              items: [
                { title: '最新结论', value: overallText(report.latestOverall), tone: overallTone(report.latestOverall) },
                { title: '通过率', value: `${Math.round((report.passRate ?? 0) * 1000) / 10}%`, hint: `${report.missions.length} 轮` },
                { title: '规则', value: report.rules.length, hint: `启用 ${report.rules.filter((rule) => rule.enabled !== false).length}` },
              ],
            }),
            h(Section, { title: '规则' },
              h(Table, {
                columns: [
                  { key: 'name', title: '名称', render: (row) => h('span', { style: { fontWeight: 500 } }, row.name) },
                  { key: 'metricPath', title: '指标路径', render: (row) => h('code', { style: S.code }, row.metricPath) },
                  { key: 'expr', title: '条件', render: (row) => h('code', { style: S.code }, `${row.operator} ${JSON.stringify(row.threshold)}`) },
                  { key: 'severity', title: '级别', render: (row) => h(Pill, { tone: row.severity === 'error' ? 'error' : 'warn' }, row.severity) },
                  { key: 'enabled', title: '状态', render: (row) => (row.enabled === false ? h(Pill, { tone: 'dim' }, '停用') : h(Pill, { tone: 'ok' }, '启用')) },
                  {
                    key: 'del', title: '', align: 'right', render: (row) => h('button', {
                      type: 'button',
                      style: { ...S.btn, padding: '3px 9px', fontSize: 11.5 },
                      onClick: () => data.onDelete?.(row.id),
                    }, '删除'),
                  },
                ],
                rows: report.rules,
                empty: '这个项目还没有规则；在下面新增一条',
              })),
            h(Section, { title: '门禁矩阵', hint: '规则 × 最近 N 轮' },
              h(Table, {
                columns: [
                  { key: 'missionId', title: '轮次', render: (row) => h('code', { style: S.code }, row.missionId) },
                  { key: 'overall', title: '结论', render: (row) => h(Pill, { tone: overallTone(row.overall) }, overallText(row.overall)) },
                  { key: 'pass', title: '通过', align: 'right', render: (row) => row.passedCount },
                  { key: 'fail', title: '失败', align: 'right', render: (row) => row.failedCount },
                  { key: 'missing', title: '缺失', align: 'right', render: (row) => row.missingCount },
                  {
                    key: 'detail', title: '失败详情', render: (row) => {
                      const failed = row.cells.filter((cell) => cell.passed === false)
                      return failed.length ? h('span', { style: { color: C.danger } }, failed.map((cell) => cell.message).join('；')) : h('span', { style: S.muted }, '—')
                    },
                  },
                ],
                rows: report.missions,
              })),
            h(Section, { title: '新增规则' }, h(RuleForm, { project: data.project, onSave: data.onSave })))
          : h(Empty, null, '选择项目后显示门禁矩阵'))
    }

    function RuleForm({ project, onSave }) {
      const [form, setForm] = React.useState({ name: '', metricPath: '', operator: '>=', threshold: '0', severity: 'error' })
      const [said, setSaid] = React.useState('')
      const update = (key) => (event) => setForm({ ...form, [key]: event.target.value })
      const save = async () => {
        try {
          await onSave?.({ project, ...form, threshold: Number.isNaN(Number(form.threshold)) ? form.threshold : Number(form.threshold) })
          setSaid('已保存')
          setForm({ name: '', metricPath: '', operator: '>=', threshold: '0', severity: 'error' })
        } catch (error) {
          setSaid(`保存失败：${error.message ?? error}`)
        }
      }
      return h('div', { style: { ...S.row, gap: 8, paddingTop: 4 } },
        h('input', { 'aria-label': '规则名称', style: { ...S.input, minWidth: 140 }, placeholder: '规则名称…', autoComplete: 'off', value: form.name, onChange: update('name') }),
        h('input', { 'aria-label': '指标路径', style: { ...S.input, minWidth: 180 }, placeholder: '指标路径，如 headline.acc…', spellCheck: false, autoComplete: 'off', value: form.metricPath, onChange: update('metricPath') }),
        h('select', { 'aria-label': '比较运算符', style: { ...S.input, minWidth: 72 }, value: form.operator, onChange: update('operator') },
          ['>=', '<=', '>', '<', '==', '!='].map((op) => h('option', { key: op, value: op }, op))),
        h('input', { 'aria-label': '阈值', style: { ...S.input, minWidth: 80 }, placeholder: '阈值…', spellCheck: false, autoComplete: 'off', value: form.threshold, onChange: update('threshold') }),
        h('select', { 'aria-label': '严重级别', style: { ...S.input, minWidth: 96 }, value: form.severity, onChange: update('severity') },
          h('option', { value: 'error' }, 'error'), h('option', { value: 'warning' }, 'warning')),
        h('button', { type: 'button', style: S.btnPrimary, onClick: save }, '保存规则'),
        said ? h('span', { 'aria-live': 'polite', style: { ...S.muted, fontSize: 12 } }, said) : null)
    }

    // 6) 血缘与异常雷达
    function LineageView({ data, error }) {
      if (error) return h(ErrorBox, { error })
      if (!data) return h(Empty, null, '读取中…')
      const graph = data.graph
      if (!graph) return h(Empty, null, '暂无血缘数据')
      const taskNodes = graph.nodes.filter((node) => node.kind === 'task')
      const artifactNodes = graph.nodes.filter((node) => node.kind === 'artifact')
      const anomalyTotal = graph.summary?.anomalies ?? 0
      return h(Fragment, null,
        h(MetricStrip, {
          items: [
            { title: '任务节点', value: taskNodes.length },
            { title: '产物节点', value: artifactNodes.length },
            { title: '边', value: graph.edges.length },
            { title: '异常点', value: anomalyTotal, tone: anomalyTotal > 0 ? 'error' : undefined },
          ],
        }),
        h(Section, { title: '热点产物', hint: '被 2 个以上任务共享' },
          h(Table, {
            columns: [
              { key: 'path', title: '产物', render: (row) => h('code', { style: S.code }, row.path) },
              { key: 'weight', title: '引用任务数', align: 'right', render: (row) => h(Pill, { tone: 'accent' }, String(row.weight)) },
              { key: 'tasks', title: '任务', render: (row) => h('span', { style: S.muted }, row.tasks.join(', ')) },
            ],
            rows: graph.hubs,
            empty: '没有共享产物（回执 JSON 里带 artifacts 字段才会画）',
          })),
        h(Section, { title: '轮次链' },
          h(Table, {
            columns: [
              { key: 'source', title: '从', render: (row) => h('code', { style: S.code }, row.source) },
              { key: 'target', title: '到', render: (row) => h('code', { style: S.code }, row.target) },
              { key: 'kind', title: '关系', render: (row) => h(Pill, { tone: 'dim' }, row.kind) },
            ],
            rows: graph.edges.filter((edge) => edge.kind === 'round-chain').slice(0, 30),
            empty: '同一项目内至少两轮才会形成轮次链',
          })),
        h(Section, { title: '异常雷达', hint: '对每个数值指标做稳健 z 检测' },
          (graph.radar ?? []).length
            ? graph.radar.map((item) => h('div', { key: item.metricPath, style: { marginBottom: 14 } },
              h('div', { style: { fontSize: 12.5, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8 } },
                h('code', { style: S.code }, item.metricPath),
                h('span', { style: S.muted }, `中位数 ${item.median} / MAD ${item.mad}`)),
              h(Table, {
                columns: [
                  { key: 'taskId', title: '轮次', render: (row) => h('code', { style: S.code }, row.taskId) },
                  { key: 'value', title: '值', align: 'right' },
                  { key: 'z', title: 'z', align: 'right' },
                  { key: 'direction', title: '方向', render: (row) => (row.direction === 'up' ? '偏高' : '偏低') },
                ],
                rows: item.anomalies,
              })))
            : h(Empty, null, '没有检测到异常点')))
    }

    // 7) 全文检索
    function SearchView({ data, error }) {
      const [q, setQ] = React.useState(data?.q ?? '')
      if (error) return h(ErrorBox, { error })
      return h(Fragment, null,
        h('div', { style: { ...S.row, marginBottom: 18, gap: 8 } },
          h('input', {
            type: 'search',
            'aria-label': '全文检索关键词',
            style: { ...S.input, flex: '1 1 280px', maxWidth: 440 },
            placeholder: '搜标题、正文或回执内容…',
            autoComplete: 'off',
            value: q,
            onChange: (event) => setQ(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') data?.onSearch?.(q) },
          }),
          h('button', { type: 'button', style: S.btnPrimary, onClick: () => data?.onSearch?.(q) }, '检索')),
        data?.loading ? h(Empty, null, '检索中…') : null,
        data?.results
          ? h(Table, {
            columns: [
              { key: 'taskId', title: '任务', render: (row) => h('code', { style: S.code }, row.taskId) },
              { key: 'title', title: '标题', render: (row) => h('span', { style: { fontWeight: 500 } }, row.title) },
              { key: 'project', title: '项目', render: (row) => (row.project ? h(Pill, { tone: 'accent' }, row.project) : h('span', { style: S.muted }, '—')) },
              { key: 'status', title: '状态', render: (row) => h(StatusDot, { status: row.status }) },
              { key: 'at', title: '时间', align: 'right', render: (row) => h('span', { style: S.muted }, shortTime(row.createdAt)) },
            ],
            rows: data.results,
            empty: '没有命中',
          })
          : h(Empty, null, '输入关键词后回车检索（SQLite FTS5）'))
    }

    // ------------------------------------------------------------ 面板壳
    const VIEWS = [
      { id: 'overview', label: '任务总览', View: OverviewView, load: (api) => api.request('summary') },
      {
        id: 'access',
        label: '接入指引',
        View: AccessView,
        load: async (api) => {
          const [health, config] = await Promise.all([api.request('health'), api.request('config')])
          const base = `http://${health.host}:${health.port}`
          return { health, config, baseUrl: base }
        },
      },
      {
        id: 'diff',
        label: '两轮 Diff',
        View: DiffView,
        load: async (api, state) => {
          const tasks = (await api.request('tasks?limit=60')).tasks ?? []
          const left = state?.left ?? ''
          const right = state?.right ?? ''
          const result = left && right ? await api.request(`diff?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`) : null
          return { tasks, left, right, result }
        },
      },
      {
        id: 'series',
        label: '指标演化',
        View: SeriesView,
        load: async (api, state) => {
          const metrics = (await api.request('metrics')).metrics ?? []
          const metricPath = state?.metricPath && metrics.some((item) => item.path === state.metricPath) ? state.metricPath : metrics[0]?.path
          const current = metricPath ? await api.request(`series?metric=${encodeURIComponent(metricPath)}`) : null
          return { metrics, metricPath: metricPath ?? null, current }
        },
      },
      {
        id: 'gate',
        label: '回归门禁',
        View: GateView,
        load: async (api, state) => {
          const projects = (await api.request('projects')).projects ?? []
          const named = projects.filter((item) => item.project)
          const project = state?.project && named.some((item) => item.project === state.project) ? state.project : named[0]?.project
          const report = project ? await api.request(`gate?project=${encodeURIComponent(project)}`) : null
          return { projects, project: project ?? null, report }
        },
      },
      {
        id: 'lineage',
        label: '血缘与雷达',
        View: LineageView,
        load: async (api, state) => {
          const graph = await api.request(`lineage${state?.project ? `?project=${encodeURIComponent(state.project)}` : ''}`)
          return { graph }
        },
      },
      {
        id: 'search',
        label: '全文检索',
        View: SearchView,
        load: async (api, state) => {
          const q = state?.q ?? ''
          if (!q) return { q: '', results: null }
          const results = (await api.request(`search?q=${encodeURIComponent(q)}`)).tasks ?? []
          return { q, results }
        },
      },
    ]

    function BridgeDeckPanel() {
      const [active, setActive] = React.useState(VIEWS[0].id)
      const [query, setQuery] = React.useState({})
      const view = VIEWS.find((item) => item.id === active) ?? VIEWS[0]
      const state = useApi(() => view.load(api, query[view.id]), [view.id, JSON.stringify(query[view.id] ?? {})])

      // 顶栏实时心跳：每 3 秒拉一次 /health，一眼看到 BridgeDeck 在不在跑、有没有任务在执行
      const [live, setLive] = React.useState({ online: null, running: 0, queued: 0, port: null, dataDir: '' })
      React.useEffect(() => {
        let alive = true
        const poll = async () => {
          try {
            const info = await api.request('health')
            if (!alive) return
            setLive({
              online: Boolean(info?.ok),
              running: info?.stats?.running ?? 0,
              queued: info?.stats?.queued ?? 0,
              port: info?.port ?? null,
              dataDir: info?.dataDir ?? '',
            })
          } catch {
            if (alive) setLive((prev) => ({ ...prev, online: false, running: 0, queued: 0 }))
          }
        }
        poll()
        const timer = typeof setInterval === 'function' ? setInterval(poll, 3000) : null
        return () => {
          alive = false
          if (timer !== null && typeof clearInterval === 'function') clearInterval(timer)
        }
      }, [])

      // 顶栏显眼模型切换：自动读取 DSH 全部订阅模型（含 opencode-go 等），切换即保存
      const modelsApi = useApi(() => api.request('models'), [])
      const cfgApi = useApi(() => api.request('config'), [])
      const [selectedModel, setSelectedModel] = React.useState('')
      const [modelSaved, setModelSaved] = React.useState('')
      React.useEffect(() => {
        if (cfgApi.data) setSelectedModel(cfgApi.data.defaultModel ?? '')
      }, [cfgApi.data])
      const onChangeModel = async (event) => {
        const nextModel = event.target.value
        setSelectedModel(nextModel)
        setModelSaved('保存中…')
        try {
          await api.request('config', {
            body: {
              defaultModel: nextModel,
            },
          })
          setModelSaved('已保存')
        } catch (error) {
          setModelSaved(`失败：${error.message ?? error}`)
        }
      }

      const pick = (patch) => setQuery((prev) => ({ ...prev, [view.id]: { ...(prev[view.id] ?? {}), ...patch } }))

      const Extra = {
        diff: { onPick: (left, right) => pick({ left, right }) },
        series: { onPick: (metricPath) => pick({ metricPath }) },
        gate: {
          onPick: (project) => pick({ project }),
          onSave: async (rule) => { await api.request('rules', { body: rule }); state.refresh() },
          onDelete: async (id) => { await api.request('rules/delete', { body: { id } }); state.refresh() },
        },
        search: {
          onSearch: (q) => pick({ q }),
        },
      }[view.id] ?? {}

      const data = state.data ? { ...state.data, ...Extra } : (view.id === 'search' ? { ...Extra, q: '' } : null)

      const liveTone = live.online === false ? 'error' : live.running > 0 ? 'accent' : live.online === true ? 'ok' : 'dim'
      const liveText = live.online === false
        ? '● 离线'
        : live.running > 0
          ? `● 执行中 ${live.running}${live.queued > 0 ? ` · 排队 ${live.queued}` : ''}`
          : live.online === true
            ? `● 运行中 · 空闲`
            : '● 检测中…'
      const catalog = modelsApi.data
      const groups = catalog?.groups ?? []
      const known = groups.some((group) => group.models.some((model) => `${group.id}/${model.id}` === selectedModel))

      return h('div', { style: S.root },
        h('header', { style: S.topbar },
          h('div', { style: S.topbarLeft },
            h('span', { style: S.navBrand }, 'BridgeDeck'),
            h('nav', { style: S.nav, 'aria-label': 'BridgeDeck 导航' },
              ...VIEWS.map((item) => {
                const isActive = item.id === view.id
                return h('button', {
                  key: item.id,
                  type: 'button',
                  'aria-current': isActive ? 'page' : undefined,
                  style: S.navItem(isActive),
                  onClick: () => setActive(item.id),
                }, h('span', { style: S.navDot(isActive), 'aria-hidden': 'true' }), item.label)
              }))),
          h('div', { style: S.topbarRight },
            h('span', {
              style: S.pill(liveTone),
              title: live.port ? `127.0.0.1:${live.port}${live.dataDir ? ` · ${live.dataDir}` : ''}` : 'BridgeDeck 服务状态',
            }, liveText),
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: C.dim } },
              h('span', null, '模型'),
              h('select', {
                'aria-label': '默认模型',
                style: { ...S.input, minWidth: 160, maxWidth: 230, padding: '4px 8px', fontSize: 12 },
                value: selectedModel,
                onChange: onChangeModel,
              },
                h('option', { value: '' },
                  `继承 DSH 默认${catalog?.defaultRef ? ` (${catalog.defaultRef})` : ''}`),
                ...(selectedModel && !known ? [h('option', { key: '__custom', value: selectedModel }, selectedModel)] : []),
                ...groups.flatMap((group) => group.models.map((model) => h('option', {
                  key: `${group.id}/${model.id}`,
                  value: `${group.id}/${model.id}`,
                }, `${group.id}/${model.id}`))))),
            modelSaved ? h('span', { 'aria-live': 'polite', style: { fontSize: 11.5, color: C.dim } }, modelSaved) : null,
            h('button', { type: 'button', style: { ...S.btn, padding: '4px 10px' }, onClick: state.refresh }, '刷新'))),
        h('div', { style: S.main },
          h('div', { style: S.body }, h(view.View, { data, error: state.error }))))
    }

    // 侧边栏入口图标（sidebar.panellist）：宿主自动渲染整行按钮、label 文字与点击切换，
    // 这里只返回 16×16 线性 SVG 图标，与「插件 / 插件市场 / 记忆系统」视觉完全一致。
    function PanelListEntry() {
      return h('svg', {
        width: 16,
        height: 16,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
      h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
      h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
      h('path', { d: 'M14 17.5h7M17.5 14v7' }))
    }

    // 设置页配置区（settings.section）
    function SettingsSection() {
      const cfg = useApi(() => api.request('config'), [])
      const models = useApi(() => api.request('models'), [])
      const [allowlist, setAllowlist] = React.useState(null)
      const [dataDir, setDataDir] = React.useState('')
      const [defaultModel, setDefaultModel] = React.useState('')
      const [said, setSaid] = React.useState('')
      React.useEffect(() => {
        if (!cfg.data) return
        setDataDir(cfg.data.dataDir ?? '')
        setAllowlist((cfg.data.targetCwdAllowlist ?? []).join('\n'))
        setDefaultModel(cfg.data.defaultModel ?? '')
      }, [cfg.data])
      const save = async () => {
        if (!cfg.data) {
          setSaid('配置尚未加载完成，请稍候再保存')
          return
        }
        try {
          await api.request('config/sensitive', {
            body: {
              dataDir,
              defaultModel,
              targetCwdAllowlist: String(allowlist ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
              confirmNonce: cfg.data.confirmNonce,
            },
          })
          setSaid('已保存，下次启动插件时生效')
          cfg.refresh()
        } catch (error) {
          setSaid(`保存失败：${error.message ?? error}`)
        }
      }
      const catalog = models.data
      const groups = catalog?.groups ?? []
      const known = groups.some((group) => group.models.some((model) => `${group.id}/${model.id}` === defaultModel))
      return h('div', { style: { padding: '4px 0', maxWidth: 720 } },
        h('div', { style: { ...S.notice, marginBottom: 18 } },
          'BridgeDeck 的数据目录、默认模型与派单白名单。改动写入 <dataDir>/settings.json，下次启动生效（不会热改正在运行的插件）。'),
        h(Section, { title: '数据目录' },
          h('input', {
            'aria-label': '数据目录',
            spellCheck: false,
            autoComplete: 'off',
            style: { ...S.input, width: '100%', boxSizing: 'border-box' },
            value: dataDir,
            onChange: (event) => setDataDir(event.target.value),
            placeholder: '留空则按默认规则推断…',
          })),
        h(Section, {
          title: '默认模型',
          hint: catalog?.available
            ? '派单未指定 model 时用它；留空则继承 DSH 当前默认模型'
            : '宿主没有提供模型服务（ctx.llm），只能继承 DSH 默认或按次指定',
        },
          h('select', {
            'aria-label': '默认模型',
            style: { ...S.input, width: '100%', boxSizing: 'border-box' },
            value: defaultModel,
            onChange: (event) => setDefaultModel(event.target.value),
          },
            h('option', { value: '' },
              `继承 DSH 当前默认模型${catalog?.defaultRef ? `（${catalog.defaultRef}）` : ''}`),
            ...(defaultModel && !known ? [h('option', { key: '__custom', value: defaultModel }, `${defaultModel}（自定义）`)] : []),
            ...groups.flatMap((group) => group.models.map((model) => h('option', {
              key: `${group.id}/${model.id}`,
              value: `${group.id}/${model.id}`,
            }, `${group.id}/${model.id}${model.name && model.name !== model.id ? ` · ${model.name}` : ''}`))),
            ),
          groups.length === 0
            ? h('div', { style: { ...S.muted, fontSize: 12, marginTop: 6 } }, '没有从宿主读到可用模型列表；可以先留空，按次派单时再用 model 参数指定。')
            : h('div', { style: { ...S.muted, fontSize: 12, marginTop: 6 } },
              `共 ${groups.reduce((sum, group) => sum + group.models.length, 0)} 个模型，来自 ${groups.length} 个 provider`)),
        h(Section, { title: '派单白名单', hint: '每行一个绝对路径；留空 = 只允许沙箱' },
          h('textarea', {
            'aria-label': '派单白名单',
            spellCheck: false,
            style: S.textarea,
            value: allowlist ?? '',
            onChange: (event) => setAllowlist(event.target.value),
            placeholder: 'D:\\work\\proj-a',
          })),
        h('div', { style: S.row },
          h('button', { type: 'button', style: S.btnPrimary, onClick: save }, '保存'),
          said ? h('span', { 'aria-live': 'polite', style: { ...S.muted, fontSize: 12 } }, said) : null,
          h('span', { style: { ...S.muted, fontSize: 12 } }, cfg.data ? `当前：${cfg.data.dataDir}` : '')))
    }

    // ------------------------------------------------------------ 小工具
    function shortTime(value) {
      if (!value) return '—'
      const text = String(value)
      return text.length >= 19 ? `${text.slice(5, 10)} ${text.slice(11, 19)}` : text
    }

    function shortPath(value) {
      if (!value) return '—'
      const text = String(value)
      return text.length > 34 ? `…${text.slice(-33)}` : text
    }

    function overallText(value) {
      return ({ pass: '通过', fail: '失败', warn: '警告', nodata: '无数据' })[value] ?? String(value ?? '—')
    }

    function valueText(value) {
      if (value === null || value === undefined) return h('span', { style: S.muted }, '—')
      if (typeof value === 'object') return h('code', { style: S.code }, JSON.stringify(value).slice(0, 80))
      return String(value)
    }

    // ------------------------------------------------------------ 注册
    const api = { request, apiUrl }
    let hostCtx = null

    function apply(ctx) {
      hostCtx = ctx
      const register = (owner, options, Component, label) => {
        try {
          ctx.slots.inject(owner, () => ctx.slots.register({ name: owner, ...options }, Component))
        } catch (error) {
          console.warn(`[dsh-bridgedeck] 槽位 ${owner}（${label}）注册失败：`, error?.message ?? error)
        }
      }

      register('main', { key: PANEL_ID, order: 90, children: {} }, BridgeDeckPanel, '主面板')
      register('sidebar.panellist', { id: PANEL_ID, order: 90, label: () => 'BridgeDeck 控制台' }, PanelListEntry, '侧边栏入口')
      register('settings.section', { id: 'bridgedeck', order: 90, label: () => 'BridgeDeck' }, SettingsSection, '设置区')
    }

    return {
      inject: ['slots'],
      apply,
      // 导出给测试与静态预览用（DSH 运行时不看这些字段）
      PANEL_ID,
      VIEWS,
      views: { OverviewView, AccessView, DiffView, SeriesView, GateView, LineageView, SearchView, BridgeDeckPanel, PanelListEntry, SettingsSection },
      api,
      helpers: { shortTime, shortPath, overallText, valueText },
      getContext: () => hostCtx,
    }
  },
})
