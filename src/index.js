// dsh-bridgedeck 插件入口。
//
// 纯增量：只注册自己的服务/工作区/监听，不修改、不覆盖、不替换任何既有插件；
// 所有资源在 ctx.effect 里持有，卸载即回收。
// 配置非法或端口被占时**只记日志并保持惰性**，绝不 throw 到宿主（不破坏其他插件）。
import { createRuntime } from './runtime.js'

export const name = 'dsh-bridgedeck'
export const inject = []

export function apply(ctx, config = {}) {
  let runtime = null
  let stopped = false
  const logger = (() => {
    const base = (level) => (...args) => {
      try {
        const fn = console[level] ?? console.log
        fn('[dsh-bridgedeck]', ...args)
      } catch { /* 控制台不可用 */ }
    }
    return { info: base('log'), warn: base('warn'), error: base('error') }
  })()

  ctx.effect(() => {
    let active = null
    try {
      active = createRuntime({ ctx, config, logger })
      runtime = active
      active.start().catch((error) => {
        logger.error(`启动失败：${error?.message ?? error}`)
      })
    } catch (error) {
      // 配置错误 / 端口保留 / 目录不可写：插件保持惰性，不影响 DSH 与其他插件
      logger.error(`未启动：${error?.message ?? error}`)
    }
    return () => {
      stopped = true
      runtime = null
      if (active) active.stop().catch(() => {})
    }
  })

  // 供宿主/排障代码读取的最小信息（不注册任何全局钩子）
  return { name, pid: process.pid, stopped: () => stopped }
}
