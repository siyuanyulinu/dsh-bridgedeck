---
name: dsh-bridgedeck
description: 把任务派给本机 DeepSeek Harness（DSH）的隔离会话执行，并取回流式进度与结构化结果。适用于「外部 AI 需要调用 DSH 干活」或「本机需要一条不经过文件桥的派单通道」的场景；支持 MCP 与 HTTP/SSE 两种接法。
---

# dsh-bridgedeck 外部调用 Skill

这个 Skill 让任何 AI 工具（Antigravity、Claude Code、Codex、Cursor、Cline…）**直接**把任务派给本机的 DSH 执行：
不需要 `codex-bridge` 那种 `inbox/outbox` 文件夹，也不需要 `_watch.lock` 看门狗。

派单只在 DSH 的**独立工作区 + 独立会话命名空间 + 独立数据目录**里跑，不会串到你正在用的会话。

---

## 0. 先确认 DSH 侧已就绪

| 项目 | 怎么确认 |
|---|---|
| 插件已安装并启用 | DSH → 插件（Plugins）里能看到 `BridgeDeck 直连派单` |
| 服务已起来 | `curl http://127.0.0.1:51688/health` 返回 `{"ok":true,…}` |
| token | 在 `<dataDir>/token` 文件里；`<dataDir>` 由 `/health` 的 `dataDir` 字段给出 |

`/health` 是唯一免鉴权接口；其余接口都要 `Authorization: Bearer <token>`。

---

## 1. 接入方式 A：MCP（推荐）

MCP 客户端配置（Streamable HTTP）：

```jsonc
{
  "mcpServers": {
    "dsh-bridgedeck": {
      "type": "streamableHttp",
      "url": "http://127.0.0.1:51688/mcp",
      "headers": { "Authorization": "Bearer <token>" },
      "timeout": 120000
    }
  }
}
```

> 若你的客户端不支持自定义 header，且只在本机使用，可在插件配置里显式设一个 token 并用不带的简化客户端；
> **不要**为了省事把端口暴露到公网。

连上后有 11 个工具：能力查询 1 个（`bridgedeck_capabilities`）＋派单 5 个（`bridgedeck_dispatch` / `status` / `stream` / `wait_result` / `cancel`）
＋只读查询 5 个（`bridgedeck_search` / `diff` / `series` / `check_rules` / `lineage`）。

## 2. 接入方式 B：HTTP 降级（无需 MCP SDK）

```bash
BASE=http://127.0.0.1:51688
AUTH="Authorization: Bearer $(cat <dataDir>/token)"

# 派单
curl -s -X POST $BASE/api/dispatch -H "$AUTH" -H 'content-type: application/json' \
  -d '{"prompt":"把 src/foo.js 里的 x 改成 y，并跑测试","title":"小重构"}'

# 查状态
curl -s $BASE/api/status/<task_id> -H "$AUTH"

# 实时流（SSE；EventSource 无法带 header 时用 ?token=）
curl -N "$BASE/api/events/<task_id>?token=<token>"

# 阻塞等结果
curl -s -X POST $BASE/api/wait/<task_id> -H "$AUTH" -H 'content-type: application/json' -d '{"timeout_ms":120000}'

# 取消
curl -s -X POST $BASE/api/cancel/<task_id> -H "$AUTH"
```

## 3. 工具/接口语义

### 3.1 派单（5 个）

| 名称 | 入参 | 返回 |
|---|---|---|
| `bridgedeck_capabilities` | 无 | `{version, ready, sandboxDir, targetCwdAllowlist, hasAgentDriver, defaultModel, maxConcurrent, taskTimeoutMs, constraints}`（首次派单前或 `CWD_DENIED` 时先查） |
| `bridgedeck_dispatch` | `prompt`（必填）、`title?`、`target_cwd?`、`project?`、`parent_task_id?`、`model?`、`wait_result_ms?`、`first_event_ms?` | `{task:{taskId,status,model,…}}`（给了 `wait_result_ms` 则阻塞等到终态） |
| `bridgedeck_status` | `task_id?`、`limit?` | 单任务状态，或最近任务列表 |
| `bridgedeck_stream` | `task_id`、`since?`、`follow_ms?` | `{events, next_cursor, task}`：游标式增量；连续调用即流式跟随 |
| `bridgedeck_wait_result` | `task_id`、`timeout_ms?` | `{status, markdown, json, error, timedOut}` |
| `bridgedeck_cancel` | `task_id` | `{ok, status}` |

`project` 是门禁/指标演化的分组键；`parent_task_id` 是血缘图的显式父边。两个都可省略。

### 3.3 模型选择（三层优先级）

派单用哪个模型，按下面顺序取第一个能用的：

1. **单次派单** `model` 参数，形如 `opencode-go/deepseek-v4.1-flash`；
2. **插件配置** `defaultModel`（设置 → BridgeDeck → 默认模型，写入 `<dataDir>/settings.json`，下次启动生效）；
3. **DSH 部署默认**（`ctx.agentDefaultModel.currentSelection()`，即用户在 DSH 设置里选的模型）。

三处都没有时，派单直接以 `BRIDGEDECK_NO_MODEL` 失败 —— **不会**再出现"跑完但什么都没做"的假成功。
可用模型清单：

```bash
curl -s http://127.0.0.1:51688/api/models -H "Authorization: Bearer <token>"
# { "available": true, "defaultRef": "opencode-go/deepseek-v4.1-flash",
#   "groups": [ { "id": "opencode-go", "models": [ { "id": "deepseek-v4.1-flash", "name": "…" } ] } ] }
```

任务记录里的 `model` 字段是**实际使用的模型**（执行器解析后回写），不是派单时随口写的意图。

### 3.2 只读查询（5 个）

| 名称 | 入参 | 返回 |
|---|---|---|
| `bridgedeck_search` | `q`、`limit?` | 全文检索命中的任务（标题/正文/回执） |
| `bridgedeck_diff` | `left_task_id`、`right_task_id` | 结构差异（含 `numeric_delta`/`pct_change`）+ Markdown unified diff |
| `bridgedeck_series` | `metric_path`、`project?`、`limit?` | 指标序列、统计量、稳健 z 异常点 |
| `bridgedeck_check_rules` | `project`、`limit?` | 门禁矩阵（规则 × 最近 N 轮）、通过率、最新结论 |
| `bridgedeck_lineage` | `project?`、`limit?` | 任务级血缘（父任务/轮次链/共享产物热点）+ 异常汇总 |

`metric_path` 语法：`a.b[0].c` —— 只支持对象键与非负数组下标，拒绝空段、`__dunder__` 与相对路径。

`target_cwd` 的安全规则：**不传 = 在受管沙箱里跑**；传了必须在沙箱内，或在插件配置 `targetCwdAllowlist` 里报备过，否则返回 `BRIDGEDECK_CWD_DENIED`。

事件 `kind` 词表：`status`（queued/running/turn-start/turn-end…）、`assistant`（模型文本增量或整段）、`tool`（工具名与成败）、`user`、`session`（未识别的会话事件类型）、`done`（终态，带 `markdown`/`json`/`error`）。

---

## 4. 给 AI 自动安装时的默认规则（重要）

如果让 AI 自动部署本插件，**用户没有指定目录时**，按下面顺序落位，不要自己发明路径：

1. 默认：**当前会话工作区的上一级目录**下建 `dsh-bridgedeck/`
   （例：工作区是 `/home/me/proj`，则用 `/home/me/dsh-bridgedeck/`；工作区是 `D:\work\proj`，则用 `D:\work\dsh-bridgedeck\`）。
   这样数据不会进入被 git 管理的仓库目录，避免污染版本库。
2. 上一级目录不存在或不可写 → 回退 `~/.dsh-bridgedeck/`。
3. 用户显式给了路径 → 用用户的，不推断。

插件内部同一套规则（`src/config.js: resolveDataDir`），所以两边不会打架；数据目录里放 `bridgedeck.db`（任务/事件/检索）、`token`、`sandbox/`（派单默认工作目录）。

## 5. 派单边界与安全规则（别跳过这段）

- **不是文件读写工具，而是单轮（one-turn）任务派单**：一次派单只执行一个 turn，中途不能追问或纠偏，请一次性给足上下文与验收标准。
- **可写目录边界 = `target_cwd`**：
  - 不传 `target_cwd` → 落在受管沙箱 `sandbox/`；传了 → 真实路径（`realpathSync` 解析符号链接/junction 后）必须在沙箱或 `targetCwdAllowlist` 内，否则返回 `BRIDGEDECK_CWD_DENIED`。
  - 子会话的可写沙箱根就是本次 `target_cwd`，**无法写入该目录树之外的文件**；白名单只决定允许落到哪里，不扩大单次派单的可写范围。
  - **跨多个目录改动**：拆成多次派单（可用 `parent_task_id` 串联），或把共同工程父目录加入白名单后作为 `target_cwd` 传入。
  - 首次派单前或被拒时，先调 `bridgedeck_capabilities`（或 `GET /api/capabilities`）查看实际沙箱与白名单。
- **无人值守防卡死**：隔离会话自动挂载宿主默认 `agentPresets`（含 `write / edit / bash / pwsh` 工具），保持 `workspace-write` 沙箱并将审批策略设为 `never`——**工作区内免弹窗直接执行；一旦越界或触发人工授权操作，会立即返回 `rejected` 而非卡死等待弹窗**。
- **禁止混用桌面自动化**：派单后切勿退回 computer-use / 点屏幕打字补刀，否则双写冲突且不可追溯。
- **回环鉴权**：服务只监听 `127.0.0.1` / `::1`；默认强制 Bearer token（`?token=` 仅限 SSE `GET /api/events/*`）；**不要把端口转发到公网**。

## 6. 常见错误码

| code | 含义 / 处理 |
|---|---|
| `BRIDGEDECK_UNAUTHORIZED` | token 缺失或不匹配；去 `<dataDir>/token` 取 |
| `BRIDGEDECK_NOT_FOUND` | task_id 不存在（或服务换了数据目录） |
| `BRIDGEDECK_CWD_DENIED` | `target_cwd` 不在沙箱/白名单内 |
| `BRIDGEDECK_CWD_NOT_FOUND` / `BRIDGEDECK_CWD_INVALID` | 目录不存在 / 不是绝对路径 |
| `BRIDGEDECK_NO_AGENT_SERVICE` | 该 profile 没挂 agent driver，派单不可用（插件本身仍能起来） |
| `BRIDGEDECK_NO_MODEL` | 派单没给 model、插件没配 defaultModel、DSH 也没有部署默认模型 —— 三处都空 |
| `BRIDGEDECK_MODEL_UNAVAILABLE` | 指定的 provider/model 不在宿主可用清单里（见 `/api/models`） |
| `BRIDGEDECK_MODEL_INVALID` | model 写法不是 `provider/model` |
| `BRIDGEDECK_EMPTY_RESULT` | 会话跑完但一条助手消息都没有（路由不可用/没凭据/被上游拒绝），错误里带模型与会话 id |
| `BRIDGEDECK_ALREADY_FINISHED` | 任务已终态，不能再取消 |

## 7. 部署与卸载（Windows）

```powershell
# 先完全退出 DSH（含托盘进程）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1 -DryRun   # 只看计划
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1            # 真装（自动备份 profile）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1           # 回滚（-PurgeData 连数据一起删）
```

脚本会拒绝在 DSH 运行时写入；数据目录默认落在**当前工作区上一级**的 `dsh-bridgedeck/`，不可写则回退 `~/.dsh-bridgedeck/`。
