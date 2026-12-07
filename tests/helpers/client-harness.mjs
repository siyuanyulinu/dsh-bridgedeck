// 客户端组件的测试/预览骨架：提供最小 React 与模块加载器，不依赖 DOM。
// 目的：插件面板是纯函数视图，用这套骨架就能做组件测试与静态渲染，而不必起浏览器。
let counter = 0

export function createFakeReact() {
  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const useState = (initial) => [typeof initial === 'function' ? initial() : initial, () => {}]
  return {
    Fragment,
    createElement,
    useState,
    useEffect: () => {},
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
  }
}

/** 加载 src/client.js，返回模块导出、注册记录与被选中的面板 id。 */
export async function loadClientModule() {
  const registrations = []
  const selected = []
  const React = createFakeReact()
  const ctx = {
    slots: {
      inject(owner, callback) {
        registrations.push({ owner, callback })
      },
      register(options, Component) {
        return { options, Component, dispose() {} }
      },
    },
    layout: { selectPanel: (id) => selected.push(id) },
  }
  let moduleExports = null
  const priorWindow = globalThis.window
  const priorFetch = globalThis.fetch
  globalThis.window = {
    __ModuleLoader__: {
      load({ id, factory }) {
        moduleExports = factory((name) => {
          if (name === 'react') return React
          throw new Error(`未预期的 require: ${name}`)
        })
        moduleExports.__id = id
      },
    },
  }
  const url = new URL(`../../src/client.js?t=${Date.now()}-${counter++}`, import.meta.url)
  await import(url.href)
  return {
    module: moduleExports,
    registrations,
    selected,
    ctx,
    restore() {
      globalThis.window = priorWindow
      globalThis.fetch = priorFetch
    },
    /** 让注册回调真正执行，收集每个槽位的注册选项。 */
    activate() {
      const applied = []
      for (const entry of registrations) {
        const result = entry.callback()
        applied.push({ owner: entry.owner, result })
      }
      return applied
    },
  }
}

/** 把元素树展开成可断言的结构（调用函数组件、展开 Fragment 与数组）。 */
export function render(element, depth = 0) {
  if (element === null || element === undefined || element === false || element === true) return null
  if (depth > 60) return { tag: 'max-depth', props: {}, children: [] }
  if (typeof element === 'string' || typeof element === 'number') return String(element)
  if (Array.isArray(element)) return element.map((child) => render(child, depth + 1)).filter((child) => child !== null)
  const { type, props, children } = element
  const merged = { ...props }
  if (children.length) merged.children = children.length === 1 ? children[0] : children
  if (typeof type === 'function') return render(type(merged), depth + 1)
  if (typeof type === 'symbol') return render(merged.children ?? null, depth + 1)
  return {
    tag: String(type),
    props: merged,
    children: toChildArray(merged.children).map((child) => render(child, depth + 1)).filter((child) => child !== null),
  }
}

function toChildArray(children) {
  if (children === undefined || children === null || children === false) return []
  return Array.isArray(children) ? children.flat(4) : [children]
}

/** 收集渲染结果里的全部文本（做"界面上有没有这句话"的断言）。 */
export function textOf(tree) {
  if (tree === null || tree === undefined) return ''
  if (typeof tree === 'string') return tree
  if (Array.isArray(tree)) return tree.map(textOf).join(' ')
  return textOf(tree.children)
}

/** 收集标签名（断言表格/按钮等结构存在）。 */
export function tagsOf(tree, acc = new Set()) {
  if (tree === null || tree === undefined) return acc
  if (Array.isArray(tree)) { tree.forEach((child) => tagsOf(child, acc)); return acc }
  if (typeof tree === 'string') return acc
  acc.add(tree.tag)
  tagsOf(tree.children, acc)
  return acc
}

/** 渲染成 HTML 字符串（静态预览用）。 */
export function toHtml(tree) {
  if (tree === null || tree === undefined) return ''
  if (typeof tree === 'string') return escapeHtml(tree)
  if (Array.isArray(tree)) return tree.map(toHtml).join('')
  const { tag, props, children } = tree
  const SVG_KEBAB = new Set(['strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'fillOpacity', 'strokeOpacity'])
  const attr = (key, value) => {
    if (key === 'children' || key === 'key' || value === undefined || value === null || value === false) return ''
    if (key === 'style' && typeof value === 'object') return ` style="${styleText(value)}"`
    if (typeof value === 'function') return ''
    const name = SVG_KEBAB.has(key) ? key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`) : key
    if (value === true) return ` ${name}`
    return ` ${name}="${escapeHtml(String(value))}"`
  }
  const attrs = Object.entries(props).map(([key, value]) => attr(key, value)).join('')
  if (tag === 'input' || tag === 'br' || tag === 'img') return `<${tag}${attrs}>`
  if (tag === 'textarea' || tag === 'select') return `<${tag}${attrs}>${toHtml(children)}</${tag}>`
  return `<${tag}${attrs}>${toHtml(children)}</${tag}>`
}

const UNITLESS = new Set(['fontWeight', 'lineHeight', 'opacity', 'zIndex', 'flex', 'flexGrow', 'flexShrink', 'order', 'zoom'])

function styleText(style) {
  return Object.entries(style)
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([key, value]) => {
      const cssKey = key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
      const cssVal = (typeof value === 'number' && value !== 0 && !UNITLESS.has(key)) ? `${value}px` : value
      return `${cssKey}:${cssVal}`
    })
    .join(';')
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
