# P2 验收记录（主机侧 engine + 只读工具 + 控制台；含 P2b 前端 7 视图）

> 生成时间：2026-12-07
> 环境：Windows，Node v24.20.0，Python 3.11.9（对照用的原版 BridgeDeck），SQLite 3.53.4（FTS5）
> 范围：P2a = engine 移植 + 5 个只读工具 + 控制台数据接口 + 设置接口；
> P2b = `main` 独占面板（左侧竖向导航 + 7 个中文视图）+ `sidebar.panellist` 入口 + 设置页配置区 + 组件测试 + 静态预览截图。
> P3（安装/回滚脚本 + 开源收口 + 路径脱敏）未开始。

## 0. 自动化测试

```text
$ npm run test:sandboxed
ℹ tests 80
ℹ pass 80
ℹ fail 0
ℹ duration_ms 1152.5
```

| 测试文件 | 覆盖 |
|---|---|
| `tests/engine-equivalence.test.mjs` | **与原 Python 版逐字段对照**（见 §1） |
| `tests/ui-router.test.mjs` | 控制台数据接口 9 条：健康、总览、任务、Diff、门禁、序列、血缘、检索、设置 |
| `tests/server.test.mjs` | 10 个 MCP 工具真客户端握手 + 派单/拉流/回执 + 检索/血缘/门禁 |
| `tests/queue.test.mjs` | 队列、并发、超时、取消、游标 |
| `tests/store.test.mjs` | SQLite/JSON 双引擎、中文 FTS5 |
| `tests/config.test.mjs` / `tests/isolation.test.mjs` | 目录规则、白名单、端口共存与释放 |

## 1. Engine 与原 Python 版的等价性（硬证据）

夹具不是手写的，是**用 Python 版 BridgeDeck 的真实实现跑出来**再逐条比对：

```text
$ <venv-python> tests/py-fixtures/gen.py <python版 backend 目录>
wrote tests/fixtures/engine-expected.json (22293 bytes)
```

| 对照项 | 用例数 | 结果 |
|---|---|---|
| `diff_engine.diff_json` | 11 组（标量/嵌套/增删/列表/类型变化/bool vs 数字/1 vs 1.0/null/截断） | **逐字段一致** |
| `difflib.unified_diff`（n=2） | 6 组（含空右侧、间隔远、重复行） | **逐行一致** |
| `parse_metric_path` | 21 条（含 `a..b`、`a[-1]`、`__class__`、前后空白） | **接受/拒绝完全一致** |
| `resolve_metric_path` | 3 条 | **一致** |
| `compare_values` | 14 条（含 bool 比大小、str vs int、list 值） | **结果与报错文案一致** |
| `evaluate_project` 门禁矩阵 | 5 轮 × 5 条规则（含 disabled、跨项目、缺失、null、warning 级） | **逐单元格一致** |
| `diff_missions` | 1 组 | **计数/条目/Markdown diff 一致** |

**唯一已记录的差异**：数字字面量在提示文案里的写法。Python 的 JSON 解析把 `2.0` 存成 float 并 repr 成 `2.0`，JS 的 `JSON.parse` 只能得到 `2`。
这只影响 `message` 文本，**不影响任何 pass/fail 判定**；测试里做了显式归一化，代码与文档都没藏着这一点。

## 2. 新增的 5 个只读工具（已挂到 `/mcp`）

| 工具 | 语义 |
|---|---|
| `bridgedeck_search` | 任务标题/正文/回执全文检索（FTS5） |
| `bridgedeck_diff` | 两轮结构化对比：数值 delta、增删改计数、Markdown unified diff |
| `bridgedeck_series` | 按 `metric_path` 抽跨轮序列 + 统计量 + 稳健 z 异常点 |
| `bridgedeck_check_rules` | 项目门禁矩阵：规则 × 最近 N 轮，输出 pass/fail/warn/nodata |
| `bridgedeck_lineage` | 任务级血缘（父任务 / 轮次链 / 共享产物热点）+ 异常汇总 |

MCP 侧仍是**只读**；规则的新增/删除走 HTTP 与控制台（用户主动操作），符合"授权类动作保持人工"的原则。

## 3. 控制台数据接口（挂在 DSH 自己的 webServer 上）

为什么不用 51688：桌面版页面跑在 `dsh-app://app/`，Electron 的协议处理把非静态路径转发给 Host，
所以**同源相对路径**才是能通的路（证据：`dsh-better-sidebar/src/client/host-route-url.ts` 的注释与实现）。
51688 继续只服务外部 MCP/HTTP 客户端。

已实现（前缀 `/bridgedeck/api`）：

```text
GET  health · summary · projects · tasks · task/<id> · search
GET  diff?left&right · gate?project · series?metric&project · metrics?project · lineage?project
GET  rules?project · POST rules · POST rules/delete
GET  config · POST config（写 <dataDir>/settings.json，下次启动生效）
```

安全边界：这里**不提供派单与取消**（避免页面被第三方脚本借道驱动 agent），只有查询与规则/设置保存。

## 4. 数据模型变化（都是增量、可平滑升级）

- `tasks` 新增 `project`、`parent_task_id` 两列；老库启动时自动 `ALTER TABLE` 补列（幂等，已有 P1 库实测通过）。
- 新增 `rules` 表（id / project / name / metric_path / operator / threshold / severity / enabled / created_at），threshold 以 JSON 文本存，保住 `2` 与 `"2"` 的类型差别。
- `dispatch` 新增可选 `project`、`parent_task_id`（MCP 与 REST 都支持），是门禁与血缘的挂载点。

## 5. 指标演化与异常雷达的口径（不假装等价）

- 序列：按 `metric_path` 从每轮回执 JSON 里取数值，缺值跳过。
- 统计：中位数 / MAD / 首末差 / 百分比变化。
- 异常：稳健 z 分数（尺度 = 1.4826 × MAD），`|z| ≥ 3.5` 记异常，`≥ 7` 升级为 error。
- 血缘：节点=任务，边=父任务 / 同项目轮次链 / 共享产物（`resultJson.artifacts` 约定字段）。

原 Python 版的血缘基于 codex-bridge 任务目录扫描与产物引用正则，**图模型是重写的**，因此这里不做逐行等价承诺，
只在 P2-ACCEPTANCE 与 SKILL 里写明口径。

## 6. P2b：前端 7 视图 + 组件测试 + 静态预览

### 6.1 注册形态（依据本机 0.2.2-rc.5 的真实用法）

```js
ctx.slots.inject('main', function* () {
  yield ctx.slots.register({ name: 'main', key: 'bridgedeck', order: 90, children: {} }, BridgeDeckPanel)
})
ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'bridgedeck', label: () => 'BridgeDeck 控制台' }, PanelListEntry))
ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'bridgedeck', label: () => 'BridgeDeck' }, SettingsSection))
```

三个槽位各自 `try/catch`：某个宿主没提供该槽位时只记一条 warning，不影响其它入口。

### 6.2 七个视图（左侧竖向导航 + 右内容区，全中文）

| 视图 | 内容 | 数据来源 |
|---|---|---|
| ① 任务总览 | 任务总数/成功/失败/项目 四张卡 + 最近派单表 + 项目分布 | `summary` |
| ② 接入指引 | 服务地址、数据目录、存储引擎、白名单；可复制的 MCP 配置与两条 curl 模板；**明确写着页面只读、派单走 51688** | `health` + `config` |
| ③ 两轮 Diff | 选择两轮 → 计数卡 + 路径/类型/左右值/Δ 表 + Markdown unified diff | `tasks` + `diff` |
| ④ 指标演化 | 指标选择器 + 最新值/变化/中位数·MAD/异常点 四卡 + 序列表 + 异常雷达 | `metrics` + `series` |
| ⑤ 回归门禁 | 项目选择 + 最新结论/通过率/规则数 三卡 + 规则表（含删除）+ 门禁矩阵 + 新增规则表单 | `projects` + `gate` + `rules` |
| ⑥ 血缘与雷达 | 节点统计 + 热点产物 + 轮次链 + 每个指标的异常点 | `lineage` |
| ⑦ 全文检索 | 关键词输入（回车/按钮）+ 命中表 | `search` |

设置页配置区（`settings.section`）：`dataDir` 与 `targetCwdAllowlist` 的可视化编辑，保存写 `<dataDir>/settings.json`、**下次启动生效**。

### 6.3 组件测试（`tests/client.test.mjs`，14 条）

不依赖 DOM：用 `tests/helpers/client-harness.mjs` 的最小 React（createElement/useState/useEffect）+ 假模块加载器把 `src/client.js` 真跑起来，再对渲染树断言。

覆盖：三个槽位注册与参数、API 相对路径、`request` 成功/失败/错误码、7 个视图的关键文案与结构（表格/输入框/数字）、
`data=null` 与 `error` 两种退化态不白屏、面板壳 7 个中文导航项、设置区字段。

### 6.4 静态预览

```text
$ npm run preview        # → docs/preview/panel-preview.html
```

`tests/preview.mjs` 用**同一份组件**（不是另写一套 HTML）渲染出静态页，再由 headless Chrome 截图：

- [docs/preview/panel-preview.html](preview/panel-preview.html) —— 可直接用浏览器打开
- [docs/preview/panel-preview.png](preview/panel-preview.png) —— 1240×3760 长图，7 个视图依次平铺

**诚实标注**：这是"组件真实渲染 + 合成数据"的静态预览，**不是装机截图**；真实运行时一个视图占满内容区，
这里为了让一张图看全 7 个视图，把它们顺序平铺在一个页面里。

### 6.5 有意保留的偏离

- **文案硬编码中文**，没有接 Client locale 服务。理由：本插件按需求就是单一中文界面；多语言化只需把文案抽到 `locale/*.json`，不影响结构。这是与"UI 文本走 locale 服务"惯例的已知偏离。
- **页面不提供派单/取消**（按拍板）：同源页面接口没有鉴权，开放写操作等于给任何脚本一个驱动 agent 的入口。派单统一走带 Bearer token 的 51688。

## 7. 未完成（P3）

| 项 | 状态 |
|---|---|
| 装机实测（装进真实 profile 看面板） | 按要求不做，留到 P3 由用户手动退出 DSH 后执行 |
| `install-local` / `rollback-local` 脚本 | 未开始 |
| 开源收口（README 收尾、路径脱敏、发布检查） | 未开始；`docs/API-FINDINGS.md` 第 3 行的本机路径要脱敏 |

## 8. 复现命令

```powershell
npm run test:sandboxed                     # 80 条
npm run preview                            # 生成静态预览 HTML
<venv-python> tests/py-fixtures/gen.py <python版 backend 目录>   # 重生成对照夹具
npm run demo                               # 起 51688 演示服务（mock 执行器）
node tests/smoke.mjs http://127.0.0.1:51688 <token>             # 真 MCP 客户端冒烟
```
