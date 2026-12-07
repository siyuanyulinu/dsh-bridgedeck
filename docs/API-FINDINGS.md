# API-FINDINGS — bd-r08 §1.1 五项验证结果

> 核对对象：本机正在运行的 **DSH 0.2.2-rc.5**（Desktop 打包版；安装目录形如 `<DSH_INSTALL_DIR>`，即 `resources\app.asar\dsh` 内的 CLI 包）。
> 运行时：Electron 44.7.0 / Node 24.21.0（打包内）/ Node 24.20.0（系统 PATH）/ SQLite 3.53.4。
> 核对方式：**只读**读安装包内构建产物（`lib/*.js`）与本机已装插件源码；所有结论都给出 `文件:行` 证据。未修改任何文件、未安装任何东西。
> 证据抓取脚本：`tools/probes/probe*.mjs`（通过 `ELECTRON_RUN_AS_NODE=1` 让 Electron 以 Node 模式读 app.asar）。换 DSH 版本后重跑这组探针并更新本文。

## 结论速览

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | `ctx.agents.create()` 的 cwd 入口 | **成立**：`create({ sessionId, meta: { cwd }, agentOptions, setup, signal })`，cwd 走 `meta.cwd`（必须是绝对路径），**不需要**先手动 `sessions.create` | `dsh-agent/lib/index.js:582`；`dsh-agent-loop/lib/index.js:1686-1691`；`dsh-session/lib/index.js:1832-1860` |
| 2 | `main` 槽位注册参数形态 | **成立**：`ctx.slots.inject('main', function*(){ yield ctx.slots.register({ name:'main', key:<面板ID>, … }, Component) })`；`ctx.layout.selectPanel(<面板ID>)` 切换 | `dsh-client-ui-conversation/lib/client.js`（`name:\`main\`,key:\`conversation\``）；`dsh-client-ui-plugin-manager/lib/client.js`（`key:PANEL_ID`）；`dsh-client-ui-layout/lib/client.js`（`selectPanel` 校验 `hasMainPanel(panelId)`） |
| 3 | Electron/Node 内置 SQLite 的 FTS5 | **成立**：Node 24.20（系统）与 Electron 44.7（打包）**都编译了 FTS5**，中文 `unicode61` 分词可用 | 实测：`CREATE VIRTUAL TABLE … USING fts5(b, tokenize='unicode61')` → `MATCH '门禁'` 命中；`sqlite_version() = 3.53.4` |
| 4 | `@modelcontextprotocol/sdk` 兼容性 | **成立**：可从本机 profile 解析到 **1.32.2**，`McpServer` 可实例化且带 `registerTool` | `require.resolve('@modelcontextprotocol/sdk/server/mcp.js', {paths:[DSH_INSTALL_DIR, DSH_PROFILE_DIR]})` → `…/node_modules/@modelcontextprotocol/sdk/dist/cjs/server/mcp.js` |
| 5 | 会话删除 API | **不存在**（在 4 个候选包里都没找到 `deleteSession`/`removeSession`）。`workspaceRegistry` 只有 `create` / `unarchiveSession` 等 | `dsh-workspace/lib/index.js`（`async create(path,title)`、`unarchiveSession(sessionId)`，无删除）；`dsh-api-session-controller`、`dsh-session-persistence`、`dsh-session-log-deepseek` 均无删除 |

---

## 1. 插件内创建隔离会话（含 cwd）

`AgentRegistry.create` 只是把入参转给已注册的 factory：

```js
// dsh-agent/lib/index.js:582
async create(options) {
  const ownerCtx = this.ctx;
  const { target } = this.requireFactory();
  const receiver = getTraceable(ownerCtx, target);
  return Reflect.apply(target.createAgent, receiver, [ownerCtx, options]);
}
```

默认 driver（`dsh-agent-loop`）真正消费的字段：

```js
// dsh-agent-loop/lib/index.js:1686
async createAgent(ownerCtx, options) {
  const preparation = SessionPreparation.create(this.runtime.ctx.sessions.prepare(options.sessionId, {
    ...options.seed === void 0 ? {} : { seed: options.seed },
    ...options.meta === void 0 ? {} : { meta: options.meta },
    ...options.inheritedEventCount === void 0 ? {} : { inheritedEventCount: options.inheritedEventCount }
  }));
  …
  return await this.initializeAgent(ownerCtx, {
    session: ownedPreparation.session,
    stored,
    agentOptions: options.agentOptions ?? {},
    setup: options.setup,
    signal: options.signal,
    source: "startup"
  });
}
```

`meta` 就是会话头，`cwd` 在其中且被强制要求绝对路径：

```js
// dsh-session/lib/index.js:1836（JSDoc）
// `options.meta` attaches creation metadata (validated absolute `cwd`, seed
// and parent lineage, and delegation depth) as the immutable SessionHeader
// dsh-session/lib/index.js:1091
if (record.cwd !== void 0) {
  if (typeof record.cwd !== "string") throw new Error("session header cwd must be a string");
  if (!isAbsolute(record.cwd)) throw new Error(`session header cwd must be an absolute path, got "${record.cwd}"`);
```

**本插件采用**：

```js
const handle = await ctx.agents.create({
  sessionId: `bd-${taskId}`,
  meta: { cwd: sandboxDir },          // 或白名单校验通过的 target_cwd
  agentOptions: {},                    // 继承 profile 默认模型
  setup(agentCtx, agent) { /* 会话级订阅 */ },
})
handle.agent.followup({ content: [{ type: 'text', text: prompt }], source: { kind: 'bridgedeck' } })
await handle.agent.whenIdle()
handle.dispose()
```

## 2. 内嵌全屏面板（P2 用，先锁定 API 形状）

```js
// dsh-client-ui-conversation/lib/client.js（main 槽唯一官方占用者）
slots.inject(`main`, function* () {
  yield slots.register({
    name: `main`, key: `conversation`,
    children: { 'main.conversation': { kind: 'single', scope: 'session-maybe' } },
  }, ConversationPanel)
  …
})

// dsh-client-ui-plugin-manager/lib/client.js（Plugins 页 = 另一个 global panel）
yield ctx.slots.register({ name: `main`, key: PANEL_ID, locale: NS, store, inject: () => ({…}), children: { … } }, Panel)
…
ctx.layout.selectPanel(PANEL_ID)   // 切换过去

// dsh-client-ui-layout/lib/client.js
selectPanel(panelId) {
  if (panelId !== null && !this.hasMainPanel(panelId))
    throw new Error(`layout.selectPanel: main panel "${panelId}" is not registered`)
  …
}
```

→ 结论：**面板 id 就是 `register` 的 `key`**，注册必须包在 `ctx.slots.inject('main', …)` 里；`key` 与 `children` 声明子槽位。P2 按此实现 `main` 控制台面板。

## 3. 槽位目录（本机权威清单，74 个）

P2 排布 UI 时只用下面这些真实存在的名字（从全部 `dsh-client-*` 包源码抓取，非猜测）：

```
main · rightbar · sidebar · sidebar.workspaces · sidebar.panellist · sidebar.settings
sidebar.brand.mark · sidebar.brand.name · sidebar.footer.action · sidebar.toggle.badge
sidebar.session.row.hover · sidebar.session.row.leading · sidebar.workspaces.session.row.action
sidebar.right.pane.tab · sidebar.right.pane.tab.title · sidebar.right.tab.document(.action/.actions/.office.pdf/.unpreviewable)
sidebar.right.tab.files.actions · sidebar.right.tab.guide(.actions/.entry)
shell.leading · shell.overlay · shell.quota-notice
conversation.view · conversation.composer · conversation.composer.dock · conversation.input.dock
conversation.input.overlay · conversation.input.model · conversation.input.model.options
conversation.input.permission · conversation.input.plan · conversation.input.attachments
conversation.hero.frame · conversation.hero.workspace · conversation.hero.workspace.directoryFlow
conversation.chat.node · conversation.chat.flow · conversation.chat.commandview
conversation.chat.markdown.fence · conversation.chat.reasoning.body · conversation.chat.turnTail
conversation.chat.assistant-actions · conversation.chat.message.images · conversation.chat.user.images
conversation.user.text.node · conversation.trajectory.images · conversation.approval.detail
conversation.session.header.actions(.subagent.footer) · conversation.session.header.corner
conversation.session.header.lineage · conversation.session.header.utilities · conversation.session.header.views.actions
conversation.plan-review.actions · deliverables.file.actions · deliverables.review.file.actions
settings.section · settings.action · settings.close · settings.header · settings.launcher
settings.launcher.notifications · settings.models.sign-in · settings.onboarding · settings.plugins.tab
settings.trigger · settings.general.item
plugins.add.actions · plugins.item · plugins.tab
workspace.picker.directoryFlow · workspace.toast · contextMenu.content · contextMenu.icon
tool.call.images · tool.call.toolview
```

## 4. 存储

- `node:sqlite` 在系统 Node 24.20 与打包 Electron 44.7 中都可用；**FTS5 已编译**（`tokenize='unicode61'` 对中文按字切分可用，实测 `MATCH '门禁'` 命中）。
- 本插件存储：`<dataDir>/bridgedeck.db`（WAL 模式，`tasks` / `events` / `tasks_fts` 三张表）。
- 若运行环境缺 `node:sqlite`（理论上不会），`src/store/db.js` 自动降级为 JSON 文件存储 + 子串检索，接口不变。

## 5. 会话删除能力：没有 ← **卸载治理的唯一硬缺口**

搜索过的位置与结果：

| 包 | 找过 | 结果 |
|---|---|---|
| `dsh-workspace/lib/index.js` | `archiveSession` / `deleteSession` / `removeSession` / `async create(` / `unarchiveSession(` | 只有 `create`、`unarchiveSession` 等；**无删除** |
| `dsh-api-session-controller` | `deleteSession` / `removeSession` / `delete(` | 命中的 `delete(` 是内部 `resumes` Map 的键删除，不是会话删除 |
| `dsh-session-persistence` / `dsh-session-log-deepseek` | 同上 | 无会话删除 API |

**对策（P3 rollback 脚本口径）**：插件卸载时只做三件事 —— ① 服务/监听随 `ctx.effect` 自动回收；② 删除 `<dataDir>` 整个目录（含 SQLite、沙箱产物）；③ 从 profile 移除本 bundle 行与依赖。**已产生的会话日志不删除**（DSH 无此 API），改为在 README 明确说明"派单会话会留在 `BridgeDeck` 项目分组里，需要时由用户在 UI 里自行归档"。这是能力缺口，不掩饰。

## 6. 尚未验证、代码里按防御式实现的三处

| 项 | 现状 | 代码里的处理 |
|---|---|---|
| `session/event` 的派发签名 | README 说持久化插件订阅该 feed，但未给出参数表 | 订阅 `(session, event)` 与 `(event)` 两种形态都兼容；取不到 `session.id` 时按"最近派单会话"兜底；任何异常只记日志不外抛 |
| `agent/assistant-stream` 的帧形状 | README 只描述了 start/chunk/end 的语义 | 依次尝试 `text` / `delta` / `content[]` / `message.content[]` 取文本；都取不到就跳过，最终结果仍由 `deriveMessages()` 兜底 |
| `tools/result` 的分发作用域 | 已装插件用 `ctx.on('tools/result', (exec, result) => …)`（全局） | 用全局订阅 + 按 `sessionId` 过滤；拿不到 sessionId 时不广播该事件（宁缺勿错） |

启动时会打印一次 `[dsh-bridgedeck] shape-probe` 日志（首个会话的首个事件形状），便于装机后 5 分钟内自证。

## 7. 端口占用情报（顺带核到的冲突风险）

任务文件写的是"`dsh-as-mcp-server` 的 `51631`"，但**本机实际装的 0.1.4 默认端口是 `51630`**（其 `cordis.patch.yml` 与 README 都是 51630，patch 注释还列了避开 `50551/51608/51615/62428`）。

→ 本插件把 `51630/51631/50551/51608/51615/62428` **全部列进保留端口**，默认用 `51688`，配置成这些值会直接报错拒绝启动（而不是静默抢占）。

## 8. 版本锚点

| 项 | 值 |
|---|---|
| DSH | `@deepseek-ai/dsh` 0.2.2-rc.5（Desktop 打包，`app.asar`） |
| 插件宿主 | `@deepseek-ai/cordis` 4.1.0 |
| Electron / Node | 44.7.0 / 24.21.0（打包内），24.20.0（系统 PATH） |
| SQLite | 3.53.4（FTS5 可用） |
| MCP SDK | `@modelcontextprotocol/sdk` 1.32.2 |
| 已装参考插件 | `dsh-as-mcp-server` 0.1.4、`dsh-better-sidebar` 0.33.0 |

升级 DSH 后需要重跑 `probe*.mjs` 并更新本文件；所有对 DSH 的调用都收敛在 `src/compat.js` 一层。

## 9. 模型路由：为什么 `agents.create` 会几乎立刻空转（真机首单复盘）

真机首单 `bd-000tpof2g-19ab38`（2026-12-07）跑通了隔离会话，但 `turn-start` → `turn-end` 只有 **3ms**，
`assistantMessages: 0`，任务却报 `succeeded`。现场证据：

- 会话头：`{"type":"session","version":4,"id":"bd-bd-000tpof2g-19ab38","cwd":"<dataDir>\\sandbox",...}`
- 事件序列（插件侧记录）：`status(queued,running,creating-session)` → `session(permission/preset, sandbox/mode, approval/policy)`
  → `agent-ready` → `agent/inbox/spliced` → `turn-start` → `agent/inbox/spliced` → `turn-end` → `result(空)`。
- 全程没有 `assistant/message`，也没有模型请求的痕迹。

根因：**`agents.create()` 不会替你选模型**。

- `@deepseek-ai/dsh-agent-loop` README 写明：`agents[].provider` / `agents[].model` 是"step preparation 之前必须齐全"的两项，
  未处理的路由会以 `NO_ADAPTER` 失败。
- `@deepseek-ai/dsh-api-session-controller` 自己就是这么补的：`lib/index.js:434` 起用
  `this.ctx.agentDefaultModel.currentSelection()` 的 `provider` / `model` / `reasoningEffort` 填充会话默认。
- 我们第一版传的是 `agentOptions: {}`，于是 step 准备失败、turn 立即收口；而 `readResult()` 只数消息，
  于是空结果被当成成功。

修复（本仓库 `src/runner/executor.js` + `src/engine/models.js`）：

1. 模型路由优先级 **单次派单 `model` > 插件配置 `defaultModel` > `ctx.agentDefaultModel.currentSelection()`**，
   解析结果写进 `agentOptions: { provider, model[, reasoningEffort] }`；
2. 三处都拿不到就抛 `BRIDGEDECK_NO_MODEL`，不再空转；
3. `assistantMessages === 0` 视为失败（`BRIDGEDECK_EMPTY_RESULT`），错误里带模型与会话 id；
4. 先等这一轮的 `turn/end`（有上限）再 `whenIdle()`，避免"turn 还没开始就当空闲"的竞态。

可用模型清单的宿主来源（控制台下拉框与 `GET /bridgedeck/api/models`）：

- `ctx.llm.listProviders()` → `[{ id, name }]`
- `ctx.llm.listModels(providerId)` → `[{ id, name }]`
- 默认项：`ctx.agentDefaultModel.currentSelection()`
- 参考实现：`dsh-api-session-controller/lib/index.js:524` 的 `buildModelCatalog()`（同三个调用拼装，未导出，故本仓库自建同构实现）
