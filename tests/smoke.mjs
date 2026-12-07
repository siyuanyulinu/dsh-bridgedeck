// MCP 冒烟：用真 MCP 客户端连上已运行的服务，跑完整闭环并打印实录。
//
//   node tests/smoke.mjs http://127.0.0.1:51688 <token>
//
// 需要本机能解析到 @modelcontextprotocol/sdk（装进 DSH 后就从插件依赖里来）。
import { importFromSdk, loadMcpSdk } from '../src/server/mcp.js'

const base = process.argv[2] ?? 'http://127.0.0.1:51688'
const token = process.argv[3] ?? process.env.BRIDGEDECK_TOKEN ?? ''

if (!token) {
  console.error('用法：node tests/smoke.mjs <baseUrl> <token>')
  process.exit(1)
}

const sdk = await loadMcpSdk()
if (!sdk) {
  console.error('解析不到 @modelcontextprotocol/sdk，无法做 MCP 冒烟（REST 仍可用）')
  process.exit(2)
}
console.log(`MCP SDK: ${sdk.sdkDir}`)

const { Client } = await importFromSdk('client/index.js')
const { StreamableHTTPClientTransport } = await importFromSdk('client/streamableHttp.js')

const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
})
const client = new Client({ name: 'dsh-bridgedeck-smoke', version: '0.1.0' }, { capabilities: {} })

await client.connect(transport)
const listed = await client.listTools()
console.log('工具:', listed.tools.map((tool) => tool.name).join(', '))

const dispatched = await client.callTool({
  name: 'bridgedeck_dispatch',
  arguments: { prompt: '用 MCP 派一个任务：把 README 的第二段改写得更短', title: 'MCP 冒烟' },
})
const created = JSON.parse(dispatched.content[0].text).task
console.log('派单:', created.taskId, created.status)

let cursor = 0
for (let round = 0; round < 6; round++) {
  const chunk = await client.callTool({
    name: 'bridgedeck_stream',
    arguments: { task_id: created.taskId, since: cursor, follow_ms: 2000 },
  })
  const payload = JSON.parse(chunk.content[0].text)
  cursor = payload.next_cursor
  for (const event of payload.events) console.log(`  [${event.seq}] ${event.kind}${event.text ? `: ${event.text.slice(0, 60)}` : ''}`)
  if (payload.task && ['succeeded', 'failed', 'cancelled', 'timeout'].includes(payload.task.status)) break
}

const waited = await client.callTool({
  name: 'bridgedeck_wait_result',
  arguments: { task_id: created.taskId, timeout_ms: 30000 },
})
const result = JSON.parse(waited.content[0].text)
console.log('结果:', result.status)
console.log('Markdown 前 200 字:', String(result.markdown ?? '').slice(0, 200).replace(/\n/g, ' / '))
console.log('JSON:', JSON.stringify(result.json))

await client.close()
process.exit(result.status === 'succeeded' ? 0 : 1)
