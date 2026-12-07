# P2 验收记录（主机侧：engine + 10 工具 + 控制台数据接口）

> 生成时间：2026-12-07
> 环境：Windows，Node v24.20.0，Python 3.11.9（对照用的原版 BridgeDeck），SQLite 3.53.4（FTS5）
> 本轮范围：**engine 移植 + 5 个只读工具 + 控制台数据接口 + 设置接口**；
> 面板前端（7 视图 React 组件）与 P3 脚本**尚未开始**，见 §6。

## 0. 自动化测试

```text
$ npm run test:sandboxed
ℹ tests 66
ℹ pass 66
ℹ fail 0
ℹ duration_ms 1157.33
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

## 6. 未完成（P2 剩余 / P3）

| 项 | 状态 | 说明 |
|---|---|---|
| `main` 全屏控制台面板（7 视图） | **未开始** | 数据接口已全部就绪，前端按真实槽位/主题令牌写，需要单独一轮 |
| `sidebar.panellist` 入口 | **未开始** | 与面板同批 |
| 设置页 `dataDir` / `targetCwdAllowlist` 可视化入口 | 接口就绪，UI 未开始 | 后端 `GET/POST /bridgedeck/api/config` 已可测 |
| 装机实测 | 按要求不做 | 留到 P3 由用户手动退出 DSH 后执行 |
| P3 install-local / rollback + 路径脱敏 | 未开始 | 已记入待办（`docs/API-FINDINGS.md` 第 3 行的本机路径要脱敏） |

## 7. 复现命令

```powershell
npm run test:sandboxed                     # 66 条
<venv-python> tests/py-fixtures/gen.py <python版 backend 目录>   # 重生成对照夹具
npm run demo                               # 起 51688 演示服务（mock 执行器）
node tests/smoke.mjs http://127.0.0.1:51688 <token>             # 真 MCP 客户端冒烟
```
