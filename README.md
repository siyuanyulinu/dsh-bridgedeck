# dsh-bridgedeck

原生 DeepSeek Harness（DSH / Cordis）插件：**把外部 AI 的派单直连到 DSH 的隔离会话**，
提供 MCP（Streamable HTTP）与 HTTP/SSE 两条通道，**零文件桥、零看门狗**。

> 状态：**v0.5.0 已完成真机端到端验证**。
> - 完整闭环：零文件桥直连派单（MCP Streamable HTTP + HTTP/SSE）+ SQLite/FTS5 + 三层模型路由（兼容所有 DSH 订阅与 provider）+ 内嵌全中文 7 视图控制台 + 通用外部 AI `SKILL.md` + 一键安装/回滚脚本。
> - 预览：[docs/preview/panel-preview.png](docs/preview/panel-preview.png)（组件真实渲染）。

## 它解决什么

旧的 `codex-bridge` 靠 `inbox/outbox` 文件夹 + `_watch.lock` 看门狗传递任务。这套东西有三个天然缺陷：
轮询延迟、文件竞态、以及「谁也说不清对方现在在干什么」。本插件把通道换成进程内服务：

```
外部 AI（Antigravity / Claude Code / Codex / Cursor）
        │  MCP Streamable HTTP  或  HTTP + SSE
        ▼
  :51688  dsh-bridgedeck 服务（只绑 127.0.0.1，强制 Bearer token）
        ▼
  ctx.agents.create({ sessionId: 'bd-…', meta: { cwd: <sandbox> } })
        ▼
  DSH 隔离会话：独立数据目录 + 独立会话命名空间 + 侧边栏独立工作区分组
        ▼
  结构化回执（Markdown + JSON）落 SQLite，事件流同步推给调用方
```

## 安装

**不要热改正在运行的 DSH。** 两条路，任选一条：

### A. 脚本安装（推荐，可回滚）

```powershell
# 先完全退出 DSH（含托盘进程）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1
# 自定义数据目录：
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1 -DataDir D:\work\bd-data
# 只看它要做什么：
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1 -DryRun
```

脚本做五件事：检测 DSH 是否已退出 → 备份 profile 的 `package.json` / `cordis.patch.yml` / `pnpm-lock.yaml` 到
`.rollback-dsh-bridgedeck-<时间戳>\` → 注册 bundle 与依赖（`link:<仓库路径>`）→ 把 `dataDir`/`sandboxDir` 写进 profile 补丁 →
在 profile 里跑 `pnpm install`。装完会在数据目录留一份 `install-report.json`。

`dataDir` 未指定时按规则推断：**当前工作区的上一级目录**下的 `dsh-bridgedeck/`；上一级不可写则回退 `~/.dsh-bridgedeck/`。

### B. 手动安装

1. 完全退出 DSH；
2. 重新打开 DSH → **插件（Plugins）→ 添加插件 → 从本地目录选择**本仓库目录；
3. 在插件列表里启用 `BridgeDeck 直连派单`；
4. 访问 `http://127.0.0.1:51688/health` 自检。

token 在首次启动时自动生成，位置在 `/health` 返回的 `dataDir` 下的 `token` 文件。

### 回滚

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1            # 还原备份，保留数据
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1 -PurgeData # 连数据目录一起删
```

**清不掉的残留（如实说明）**：DSH 0.2.2-rc.5 **没有会话删除 API**，派单产生的会话会留在侧边栏 `BridgeDeck` 工作区分组里，
需要时自行归档；`profile` 目录下的 `.rollback-dsh-bridgedeck-*` 备份也不会自动删，确认无误后手动清。

## 发布前自查

```bash
npm run check     # scripts/check-release.mjs
```

扫全仓：本机绝对路径 / home 路径 / 个人标记 / 各类密钥指纹 / 临时垃圾文件，并校验
`package.json` 清单、`LICENSE`、README 与 SKILL 的十工具清单是否一致。退出码 0 才允许发布。


## 配置

写在你自己 profile 的 `cordis.patch.yml`（用 `id: dsh-bridgedeck` 覆盖）里，字段见 `cordis.patch.yml` 注释：

| 字段 | 默认 | 说明 |
|---|---|---|
| `host` | `127.0.0.1` | 只允许回环地址，填别的会拒绝启动 |
| `port` | `51688` | `51630/51631/50551/51608/51615/62428` 为保留端口（前者是本机 `dsh-as-mcp-server` 的实际/文档端口） |
| `token` | 空 | 空 = 首次启动自动生成并落盘 |
| `dataDir` | 见下 | 数据目录（SQLite、token、沙箱） |
| `sandboxDir` | `<dataDir>/sandbox` | 派单默认工作目录 |
| `targetCwdAllowlist` | `[]` | 允许 `target_cwd` 指定的外部工程目录；空 = 只允许沙箱 |
| `defaultModel` | 空 | 派单默认模型，形如 `opencode-go/deepseek-v4.1-flash`；**空 = 继承 DSH 当前默认模型** |
| `maxConcurrent` | `2` | 同时执行的派单数 |
| `taskTimeoutMs` | `1800000` | 单任务超时 |
| `workspaceTitle` | `BridgeDeck` | 侧边栏独立工作区的名字 |

### 数据目录的默认落位规则（也是给 AI 自动安装的规则）

1. **显式 `dataDir`** 优先；
2. 未指定 → **当前会话工作区的上一级目录**下的 `dsh-bridgedeck/`
   （例：工作区 `D:\work\proj` → `D:\work\dsh-bridgedeck`）。这样数据不会掉进被 git 管理的仓库；
3. 上一级不存在/不可写 → `~/.dsh-bridgedeck/`。

实现见 `src/config.js` 的 `resolveDataDir()`，有对应单测。

## 接口

**派单** 5 个：`bridgedeck_dispatch`、`bridgedeck_status`、`bridgedeck_stream`、`bridgedeck_wait_result`、`bridgedeck_cancel`。
**只读查询** 5 个：`bridgedeck_search`、`bridgedeck_diff`、`bridgedeck_series`、`bridgedeck_check_rules`、`bridgedeck_lineage`。

MCP 接入、HTTP 降级调用、事件词表、错误码都在 [SKILL.md](skills/dsh-bridgedeck/SKILL.md) 里，可直接交给外部 AI 使用。

### 控制台数据接口（同源，挂 DSH 自己的 webServer）

前缀 `/bridgedeck/api`，只做查询与规则/设置保存，**不提供派单与取消**：

```text
GET  health · models · summary · projects · tasks · task/<id> · search
GET  diff?left&right · gate?project · series?metric&project · metrics?project · lineage?project
GET  rules?project · POST rules · POST rules/delete
GET  config · POST config（写 <dataDir>/settings.json，下次启动生效）
```

为什么不用 51688：桌面版页面跑在 `dsh-app://app/`，Electron 会把非静态路径转发给 Host，**同源相对路径**才是通的路；
51688 留给外部 MCP/HTTP 客户端，两边各自有各自的安全边界。

## 控制台（`main` 全屏面板）

**顶部单行清爽导航栏 + 全宽内容区**（不与 DSH 自身左侧栏挤压），全中文 7 个视图：**任务总览 · 接入指引 · 两轮 Diff · 指标演化 · 回归门禁 · 血缘与雷达 · 全文检索**。
顶部栏右侧内置**实时运行状态灯**（每 3 秒心跳显示「运行中 · 空闲 / 执行中 N / 离线」）与**显眼模型选择器**（切换即保存），侧边栏有独立入口（`sidebar.panellist`），设置页有 `dataDir` / `defaultModel` / `targetCwdAllowlist` 配置区（`settings.section`）。

- 只读观测 + 规则管理 + 设置；**页面不派单**，派单走带 token 的 51688（见「接入指引」里的可复制模板）。
- 样式只用宿主主题令牌（`--dsw-alias-*`，带兜底值），不 import 任何宿主 UI 包，不写 DOM。
- 预览：[docs/preview/panel-preview.png](docs/preview/panel-preview.png)。

### 模型选择

派单用哪个模型，三层优先级（取第一个能用的）：

1. 单次派单的 `model` 参数（MCP `bridgedeck_dispatch` / HTTP `POST /api/dispatch`），形如 `provider/model`；
2. 插件配置 `defaultModel`（设置 → BridgeDeck → 默认模型，或 `cordis.patch.yml`）；
3. **DSH 自己的部署默认模型**（`ctx.agentDefaultModel`，即用户在 DSH 设置里选的那个）。

三处都空时派单以 `BRIDGEDECK_NO_MODEL` 失败，不会假成功。可用模型清单：

```bash
curl -s http://127.0.0.1:51688/api/models -H "Authorization: Bearer <token>"
```

返回宿主 `ctx.llm` 的全部 provider/model 分组 + 当前 DSH 默认项；控制台设置页的下拉框就是它渲染的，
任务记录里的 `model` 是**执行器实际用上的模型**（解析后回写）。

> 背景：`ctx.agents.create()` **不会**替你选模型，`agentOptions` 为空时 step 准备会以 `NO_ADAPTER` 失败，
> 表现为「turn 几毫秒就结束、没有任何助手消息」。复盘见 [docs/API-FINDINGS.md](docs/API-FINDINGS.md) §9。

## 数据模型

- `tasks`：派单任务（id / title / prompt / status / project / parent_task_id / target_cwd / session_id / timestamps / result_md / result_json / error）
- `events`：任务事件流（游标 = 自增 seq）
- `rules`：回归门禁规则（project / metric_path / operator / threshold / severity / enabled）
- `tasks_fts`：FTS5 全文索引（标题 / 正文 / 回执）

`project` 与 `parent_task_id` 是门禁/血缘的挂载点，`dispatch` 时可选传入。

## 安全与派单边界

- **只监听回环地址 + 强制鉴权**：默认强制 Bearer token；除 `/health`（最小状态，不吐本机路径）外全部鉴权；`?token=` 查询串仅限 SSE `GET /api/events/*`；CORS 仅放行本机回环与 `dsh-app://app`。
- **可写目录边界（重要）**：
  - 子会话的可写沙箱根即本次传入的 `target_cwd`（不传则落在受管沙箱 `sandbox/`），子会话**写不了 `target_cwd` 目录树以外的文件**；
  - `targetCwdAllowlist` 白名单只决定允许落到哪些外部工程目录，不会扩大单次派单的可写范围；
  - **跨多个独立目录的改动**：必须拆成多次派单（可用 `parent_task_id` 串联），或将共同的工程父目录加入白名单作为 `target_cwd`（切勿把整个磁盘根目录加入白名单）。
  - 首次派单前可调 `bridgedeck_capabilities`（或 `GET /api/capabilities`）查看当前沙箱、白名单、默认模型与并发上限。
- **无人值守防卡死（审批策略）**：隔离会话自动挂载宿主默认 `agentPresets`（具备完整 `write / edit / bash / pwsh` 工具），同时保持 `workspace-write` 沙箱并将审批策略设为 `never`——**工作区内直接免弹窗执行，任何越界或需人工弹窗授权的操作会立刻返回 `rejected` 而不是挂起卡死等超时**。
- **单轮即止 & 禁止混用桌面自动化**：一次派单只执行一个 turn，请一次性给足上下文与验收标准；派单被拒或失败时，切勿退回到桌面自动化（computer-use）点屏幕补刀。
- 派单等于在本机跑一个 coding agent —— **不要把这个端口转发或暴露到公网**。

## 开发与测试

```bash
npm test                  # = node --test "tests/*.test.mjs"（每个文件独立子进程）
npm run test:sandboxed    # 在受限沙箱/无管道环境里跑（单进程，免 spawn）
npm run demo              # 起 51688 演示服务（mock 执行器，不接 DSH）
node tests/smoke.mjs http://127.0.0.1:51688 <token>   # 真 MCP 客户端冒烟
```

测试不需要安装进 DSH：执行器是接口化的，测试用 `createMockExecutor()`。
MCP 相关测试会从本机 DSH 安装目录/profile 解析 `@modelcontextprotocol/sdk`（见 `docs/API-FINDINGS.md` §5）。

## 已知限制（不粉饰）

1. **「独立工作区」是降级实现**：能建一个真实的 Workspace（侧边栏多一个项目分组）+ 独立会话/数据，
   但插件 API 没有注册顶层独立应用的能力，也做不到让这些会话在用户侧边栏里完全隐身。
2. **没有会话删除 API**：卸载时只能清服务、数据目录与配置；已产生的派单会话日志会留在 `BridgeDeck` 分组里，需要时由用户归档。
3. **MCP 的 `bridgedeck_stream` 是游标长轮询**，不是服务端推送；真正的推送走 SSE `/api/events/<task_id>`。
4. **控制台是只读观测台**：能看任务、跑门禁、改规则与设置，但**不在页面里派单**（同源页面没有鉴权）。
   派单统一走带 Bearer token 的 51688。
5. **面板文案硬编码中文**，没有接 Client locale 服务（本插件按需求就是单一中文界面；多语言化只需抽 `locale/*.json`）。
6. **血缘与异常雷达的口径是重写的**：节点=任务、边=父任务/轮次链/共享产物；异常用中位数+MAD 的稳健 z。
   原 Python 版基于 codex-bridge 目录扫描与产物引用正则，两者不做逐行等价承诺（Diff 与门禁是逐字段等价的，见 `docs/P2-ACCEPTANCE.md`）。

## 版本锚点

针对 DSH `0.2.2-rc.5` / Electron 44.7 / Node 24 开发与验证；所有 DSH API 触点收敛在 `src/runner/executor.js` 与
`src/runtime.js`（工作区注册），升级后先跑 `docs/API-FINDINGS.md` 里的探针再改这里。

## 路线图

- **P1** ✅ 直连派单闭环（MCP + HTTP/SSE）+ SQLite + 自动化测试 + SKILL.md + API 核查结论
- **P2** ✅ engine（Diff / 门禁 / 指标演化 / 血缘雷达，带 Python 等价对照）+ 5 个只读工具 + 控制台数据接口
  + `main` 全屏控制台（7 个中文视图）+ `sidebar.panellist` 入口 + 设置页
- **P3** ✅ `install-local` / `rollback-local` 脚本 + `check-release` 自检 + 全仓脱敏 + [最终验收](docs/P3-ACCEPTANCE.md)
- **待做（社区可认领）**：macOS/Linux 的安装脚本、会话归档辅助（DSH 目前无删除会话 API）、多语言文案。

## 许可

MIT，见 [LICENSE](LICENSE)。
