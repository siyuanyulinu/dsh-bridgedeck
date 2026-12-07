// 本地演示服务：不装进 DSH，用 mock 执行器起一个真的 51688 服务，
// 供人肉 curl / MCP 客户端自测。仅用于开发与验收取证。
//
//   node tests/demo-server.mjs [--port 51688] [--data <dir>] [--fail]
//
// 启动后打印一行 READY，并持续运行到 Ctrl+C。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRuntime } from '../src/runtime.js'
import { createMockExecutor } from '../src/runner/executor.js'

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const port = Number(argOf('port', 51688))
const dataDir = path.resolve(argOf('data', path.join(os.tmpdir(), 'dsh-bridgedeck-demo')))
const fail = args.includes('--fail')
fs.mkdirSync(dataDir, { recursive: true })

const runtime = createRuntime({
  executor: createMockExecutor({ delayMs: 60, failWith: fail ? '演示用失败' : null }),
  config: { dataDir, port },
  cwd: dataDir,
  homeDir: os.homedir(),
  logger: {
    info: (m) => console.log('[info]', m),
    warn: (m) => console.warn('[warn]', m),
    error: (m) => console.error('[error]', m),
  },
})

const started = await runtime.start()
console.log(`READY http://127.0.0.1:${started.port} token=${runtime.cfg.token}`)

const shutdown = async () => {
  await runtime.stop()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
setInterval(() => {}, 1 << 30)
