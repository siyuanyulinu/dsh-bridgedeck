# P1 验收记录（本地 mock / curl / MCP 实录）

> 生成时间：2026-12-07
> 环境：Windows，Node v24.20.0，DSH 0.2.2-rc.5（本机安装），SQLite 3.53.4（FTS5 可用）
> 说明：本轮**没有**把插件装进正在运行的 DSH profile（按要求），因此执行器用 `createMockExecutor()`，
> 但**服务端、鉴权、路由、SSE、MCP 协议、存储、队列、隔离目录全部是真跑**的。

## 0. 自动化测试

```text
$ npm run test:sandboxed     # = node --test --test-isolation=none --test-force-exit "tests/*.test.mjs"
ℹ tests 49
ℹ pass 49
ℹ fail 0
ℹ duration_ms 1050.35
```

普通终端里直接 `npm test`（每个测试文件独立子进程）也可以，结果相同。

覆盖：配置与目录规则（11）、存储 sqlite+json+中文检索（5）、形状适配与 mock 执行器（10）、
队列/并发/超时/取消/游标（10）、HTTP+SSE+鉴权+MCP 真客户端（8）、隔离/共存/卸载（5）。

> 注：本机沙箱禁止 `node --test` 默认的「每个文件一个子进程」（命名管道被拦，报 `spawn EPERM`），
> 因此统一加 `--test-isolation=none`。这不是插件问题，换成普通终端可以不加该参数。

## 1. 本地起服务

```text
$ node tests/demo-server.mjs --port 51688 --data <dataDir>
[info] [dsh-bridgedeck] 宿主未提供 workspaceRegistry，跳过独立工作区注册（不影响派单）
[info] [dsh-bridgedeck] 就绪 http://127.0.0.1:51688（数据目录 <dataDir>；沙箱 <dataDir>\sandbox；存储 sqlite+fts5；MCP 可用）
[info] [dsh-bridgedeck] 首次启动已生成访问 token，保存在 <dataDir>\token（Bearer 鉴权已开启）
READY http://127.0.0.1:51688 token=<48 位十六进制>
```

## 2. curl 实录

### 2.1 `/health` 免鉴权

```json
{
  "ok": true,
  "name": "dsh-bridgedeck",
  "version": "0.1.0",
  "port": 51688,
  "host": "127.0.0.1",
  "dataDir": "<dataDir>",
  "sandboxDir": "<dataDir>\\sandbox",
  "engines": { "store": "sqlite", "fts": true, "executor": "mock" },
  "stats": { "queued": 0, "running": 0, "maxConcurrent": 2 }
}
```

### 2.2 不带 token → 401

```text
HTTP 401
```

### 2.3 派单（Bearer 鉴权）

```http
POST /api/dispatch
{"prompt":"把 src/a.js 里的 x 改成 y，并跑一遍测试","title":"演示派单"}
```

```json
{
  "taskId": "bd-000tpo9tg-3e0125",
  "title": "演示派单",
  "status": "running",
  "targetCwd": "<dataDir>\\sandbox",
  "sessionId": "bd-bd-000tpo9tg-3e0125",
  "source": "http",
  "createdAt": "2026-12-07T11:12:52.707Z",
  "startedAt": "2026-12-07T11:12:52.708Z"
}
```

> `status` 直接给 `running` 是因为队列拿到就开工；状态是实时的，不是快照。不传 `target_cwd` 时落在**沙箱目录**里。

### 2.4 阻塞等回执

```http
POST /api/wait/bd-000tpo9tg-3e0125
{"timeout_ms":20000}
```

```json
{
  "task": {
    "taskId": "bd-000tpo9tg-3e0125",
    "status": "succeeded",
    "endedAt": "2026-12-07T11:12:52.769Z",
    "resultMarkdown": "# 演示派单\n\n把 src/a.js 里的 x 改成 y，并跑一遍测试\n\ncwd=<dataDir>\\sandbox",
    "resultJson": { "echo": "把 src/a.js 里的 x 改成 y，并跑一遍测试", "cwd": "<dataDir>\\sandbox", "mock": true }
  },
  "timedOut": false
}
```

### 2.5 事件重放（`?follow=0`）

```json
{
  "events": [
    { "kind": "status", "status": "queued",  "seq": 1 },
    { "kind": "status", "status": "running", "seq": 2 },
    { "kind": "assistant", "text": "收到派单，开始处理。", "seq": 3 },
    { "kind": "tool", "name": "read", "isError": false, "seq": 4 },
    { "kind": "result", "markdown": "# 演示派单…", "seq": 5 },
    { "kind": "done", "status": "succeeded", "markdown": "# 演示派单…", "seq": 6 }
  ],
  "task": { "taskId": "bd-000tpo9tg-3e0125", "status": "succeeded" }
}
```

### 2.6 SSE 实时流（`?token=`，3 秒截断）

```text
: dsh-bridgedeck stream

id: 1
event: status
data: {"kind":"status","status":"queued","seq":1,"at":"2026-12-07T11:12:52.707Z"}

id: 2
event: status
data: {"kind":"status","status":"running", …}
```

### 2.7 取消已终态任务 → 明确拒绝

```json
{ "ok": false, "error": "BRIDGEDECK_ALREADY_FINISHED", "status": "succeeded" }
```

### 2.8 越权 `target_cwd` → 400

```json
{
  "error": {
    "code": "BRIDGEDECK_CWD_DENIED",
    "message": "target_cwd 不在受管沙箱或白名单内：D:/example-outside。如需在外部工程目录执行，请把该目录加进配置项 targetCwdAllowlist。"
  }
}
```

## 3. MCP 实录（真客户端，非手写 JSON-RPC）

```text
$ node tests/smoke.mjs http://127.0.0.1:51688 <token>
MCP SDK: <本机 profile>\node_modules\@modelcontextprotocol\sdk\dist\cjs
工具: bridgedeck_dispatch, bridgedeck_status, bridgedeck_stream, bridgedeck_wait_result, bridgedeck_cancel
派单: bd-000tpo9yf-970784 running
  [7] status
  [8] status
  [9] assistant
  [10] tool
  [11] result
  [12] done
结果: succeeded
Markdown 前 200 字: # MCP 冒烟 / 用 MCP 派一个任务：把 README 的第二段改写得更短 / cwd=<dataDir>\sandbox
JSON: {"echo":"用 MCP 派一个任务：把 README 的第二段改写得更短","cwd":"<dataDir>\\sandbox","mock":true}
```

握手报文（`initialize` 直连，用于确认服务端协议版本）：

```json
{"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true}},
 "serverInfo":{"name":"dsh-bridgedeck","version":"0.1.0"}},"jsonrpc":"2.0","id":1}
```

## 4. 隔离与共存证据

| 断言 | 结果 |
|---|---|
| 数据目录 = 工作区上一级的 `dsh-bridgedeck/`（工作区里不新增文件） | ✅ 单测 |
| 上一级不可写 → 回退 `~/.dsh-bridgedeck/` | ✅ 单测 |
| 派单默认 cwd = `<dataDir>/sandbox` | ✅ 单测 + curl |
| 51630 被占时仍能在 51688 起来，且不抢对方端口 | ✅ 单测 |
| `stop()` 后端口立刻可被复占 | ✅ 单测 |
| 无 `ctx.agents` 时派单失败但不崩（`BRIDGEDECK_NO_AGENT_SERVICE`） | ✅ 单测 |
| MCP 工具名与已装插件的 `dsh_*` 不冲突 | ✅ 实测（5 个 `bridgedeck_*`） |

## 5. 没有验证到的部分（诚实清单）

1. **真 DSH 会话执行**：需要装进 profile 才能验；按用户要求本轮不装。执行器代码路径已按 `docs/API-FINDINGS.md` §1 的真实签名实现，但**未在本机跑过真 agent**。
2. **`session/event` 的真实 payload 形状**：代码按 3 种候选形状兼容（单测覆盖），但真机首个事件形状尚未观测；启动时会打 `shape-probe` 日志。
3. **侧边栏独立工作区分组**：`ctx.workspaceRegistry.create()` 未在真宿主里调用过（本地无该服务，走的是"跳过后照常派单"分支）。
4. **UI**：P1 无 UI（P2）。

## 6. 复现命令

```powershell
# 1) 单测
node --test --test-isolation=none --test-force-exit "tests/*.test.mjs"

# 2) 起演示服务（另开一个窗口）
node tests/demo-server.mjs --port 51688 --data D:\tmp\bd-demo
# 记下 READY 行的 token

# 3) curl 自测
curl.exe -s http://127.0.0.1:51688/health
curl.exe -s -X POST http://127.0.0.1:51688/api/dispatch -H "Authorization: Bearer <token>" `
  -H 'content-type: application/json' --data-binary '@req-dispatch.json'

# 4) MCP 冒烟
node tests/smoke.mjs http://127.0.0.1:51688 <token>
```

> PowerShell 坑：`"$base/events/$id?follow=0"` 里 `$id?` 会被当成变量名，必须写 `${id}?follow=0`。
> 本文件里的 curl 实录就是这个坑踩出来的，记在这里省得下次再踩。
