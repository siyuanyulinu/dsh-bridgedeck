# P3 最终验收（安装/回滚脚本 + 开源自查 + 交付收口）

> 生成时间：2026-12-07
> 环境：Windows，Node v24.20.0，Windows PowerShell 5.1（脚本目标版本）／PowerShell 7（开发侧校验）
> 本轮范围：安全安装与回滚脚本、全仓脱敏与发布前自查、最终验收记录。
> **本轮没有对运行中的 DSH profile 做任何改动**；真机首测按约定由用户手动退出 DSH 后执行（见 §5）。

## 0. 一句话

三条收口都完成：`install-local` / `rollback-local` 双脚本（带运行中拒绝、自动备份、可自定义 `dataDir`、默认目录规则与不可写回退），
全仓脱敏 + 自动化自查（`npm run check` 现在 0 问题），以及本验收记录。
测试 **80/80 通过**，`git status` 干净。

## 1. 交付物

| 文件 | 作用 |
|---|---|
| `scripts/install-local.ps1` | 安装：拒绝在 DSH 运行时写入 → 备份 profile → 注册 bundle/依赖 → 写 `dataDir`/`sandboxDir` → `pnpm install` |
| `scripts/rollback-local.ps1` | 回滚：还原备份、摘掉依赖/bundle/配置块、删链接包；`-PurgeData` 连数据目录一起删 |
| `scripts/check-release.mjs` | 发布前自查：本机路径 / 密钥指纹 / 临时垃圾 / 清单与文档一致性 |
| `tools/probes/probe*.mjs` | `docs/API-FINDINGS.md` 的证据抓取脚本（升级 DSH 后重跑即可复核） |

## 2. 安全设计（每条都有理由）

1. **运行中一律拒绝**：先枚举进程，命中 `DeepSeek` 或窗口标题含 `DeepSeek Harness` 就退出（本机实测命中 7 个进程）。
   —— 与任务要求「严禁热改运行中的 DSH」一致，脚本层面不留后门。
2. **先备份再动手**：`package.json` / `cordis.patch.yml` / `cordis.yml` / `pnpm-lock.yaml` / `pnpm-workspace.yaml`
   复制到 `profile\.rollback-dsh-bridgedeck-<时间戳>\`，回滚优先用它还原。
3. **可预览**：`-DryRun` 只打印计划、一个字节都不写。
4. **目录规则只有一处**：未指定 `dataDir` → 当前工作区上一级的 `dsh-bridgedeck/`；上一级不可写 → `~/.dsh-bridgedeck/`。
   另外处理了一个边缘情况：从仓库目录里运行会推出「数据目录 = 仓库自己」，脚本会改到同级 `bridgedeck-data`。
5. **脚本纯 ASCII**：Windows PowerShell 5.1 在文件无 BOM 时按 GBK 解码，中文注释会静默损坏脚本（本轮真的踩到了：
   两行中文注释把后面的赋值语句吃掉，报 `$dataFull` 未定义）。因此两个 `.ps1` 全部 ASCII，并在文件头写明原因。
6. **自定义配置不写死**：`-DataDir` 参数 > 默认规则；安装完把结果写进 `install-report.json` 供回滚复用。

## 3. 实测记录（本轮真跑）

### 3.1 运行中拒绝（真实环境，DSH 正在跑）

```text
Ok    repo: <repo> (version 0.4.0)
ERROR DeepSeek Harness is running: DeepSeek Harness (pid 12536), ... (7 个进程).
      Quit DSH completely first (no tray process left), then run this script again.
exit=1
```

### 3.2 计划预览（假 profile + `BRIDGEDECK_INSTALL_TEST=1` 强制 dry-run）

```text
NOTE  BRIDGEDECK_INSTALL_TEST=1: running check skipped, forced -DryRun
OK    profile: <temp>\bd-fake3-a2220a
NOTE  data directory defaults to the parent of the workspace: <repo>
WARN  data directory would have been the repository itself; using <parent>\bridgedeck-data instead
OK    data directory: <parent>\bridgedeck-data
NOTE  dry run: nothing was written
would back up profile files into <profile>\.rollback-dsh-bridgedeck-<stamp>
would add dependency dsh-bridgedeck = link:<repo with forward slashes>
would add bundle 'dsh-bridgedeck' to dsh.profile.bundles
would write config dataDir / sandboxDir into <profile>\cordis.patch.yml
would run pnpm install in the profile directory
exit=0
```

> `BRIDGEDECK_INSTALL_TEST=1` 是给验收用的钩子：**跳过运行中检查但强制 dry-run**，所以它永远不可能在 DSH 运行时写入。

### 3.3 回滚预览

```text
no backup found: would strip the entries from package.json and the patch by hand
would remove: <profile>\node_modules\dsh-bridgedeck
would keep the data directory (pass -PurgeData to delete it)
dry run: nothing was written
exit=0
```

### 3.4 脚本静态校验

| 项 | install-local.ps1 | rollback-local.ps1 |
|---|---|---|
| PowerShell 解析错误（`Parser::ParseFile`） | 0 | 0 |
| 非 ASCII 字节 | 0 | 0 |

## 4. 脱敏与发布前自查

### 4.1 修掉的内容

| 位置 | 问题 | 处理 |
|---|---|---|
| `docs/API-FINDINGS.md:3` | 本机安装路径 `D:\新建文件夹 (2)\...` | 换成 `<DSH_INSTALL_DIR>` 占位并说明其形制 |
| `docs/P1-ACCEPTANCE.md` | 一处示例请求里出现真实工作区路径 | 换成 `<workspace>` |
| `tools/probes/probe4.mjs` | 硬编码个人 profile 路径 | 改为读 `DSH_PROFILE_DIR`，未设置时明确提示 |

### 4.2 自动化自查

```text
$ npm run check
扫描 54 个文件（53 个按文本检查）
检查通过：无本机路径、无密钥、无临时垃圾，清单与文档一致。
```

检查项：盘符绝对路径 / POSIX home 路径 / 个人标记 / OpenAI·GitHub·AWS 密钥指纹 / 私钥 / 真实 Bearer token /
临时与备份文件 / 本地数据库；外加 `package.json` 清单（name、license、type、bundle patch、client 导出、files 覆盖
`src`+`scripts`+`tools`、MCP SDK 依赖）、`LICENSE` 为 MIT、README 与 SKILL 都列全 10 个工具、README 交代安装/回滚脚本。

> 白名单只有三条，都是文档里的示例目录（`D:\work\...`、`C:\data\...`、`D:\tmp\bd-demo`），不是真实数据。

## 5. 装机实测 5 分钟自检清单（用户手动执行）

退出 DSH 后按顺序做，每步都有明确期望；任一步不符就先回滚再报现象。

| # | 动作 | 期望 | 不符时看哪里 |
|---|---|---|---|
| 1 | 完全退出 DSH（托盘也要退） | `Get-Process` 里没有 `DeepSeek Harness` | 任务管理器 |
| 2 | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1` | 末行 `OK install complete`，给出 profile / data / backup / report 四条路径，退出码 0 | 脚本输出里的 `ERROR` 行 |
| 3 | 启动 DSH → 插件页 | 能看到 `BridgeDeck 直连派单` 且为启用态（新装可能需要重启一次） | `install-report.json` 与 `plugin_manager` 列表 |
| 4 | `curl http://127.0.0.1:51688/health` | `{"ok":true,...,"engines":{"store":"sqlite","fts":true,...}}` | DSH 日志里的 `[dsh-bridgedeck]` 行 |
| 5 | 侧边栏点 `BridgeDeck 控制台` | 打开 `main` 全屏面板，左侧 7 个中文导航项，①任务总览有数据或空态提示 | 浏览器控制台 `slot entry crashed` |
| 6 | 面板「接入指引」看服务地址/数据目录/白名单 | 与第 4 步端口一致、`dataDir` 与安装脚本打印一致 | 设置 → BridgeDeck |
| 7 | 用带 token 的 curl 派一条最小任务（模板在视图②） | `task_id` 返回，`/api/wait` 最终 `succeeded`，回执 Markdown 有内容 | `[dsh-bridgedeck] shape-probe` 日志（首次事件形状） |
| 8 | 控制台 ③ 选两轮做 Diff、⑤ 看门禁 | 有结构差异/矩阵，不白屏 | 面板接口 404 说明同源路由未挂上 |

**回滚**：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1`（加 `-PurgeData` 连数据目录一起删）。

**回滚也清不掉的（如实说）**：DSH 0.2.2-rc.5 没有会话删除 API，派单产生的会话会留在侧边栏 `BridgeDeck` 工作区分组，
需要时在 UI 里归档；`profile` 目录下的 `.rollback-dsh-bridgedeck-*` 备份要手动删。

## 6. 测试与仓库状态

```text
$ npm run test:sandboxed
ℹ tests 80
ℹ pass 80
ℹ fail 0
ℹ duration_ms ~1150
```

```text
$ git status --porcelain
（空）
$ git log --oneline -1
<见下方"最终提交">
```

| 检查 | 结果 |
|---|---|
| 单元/集成测试 | 80/80 通过（在交付目录复跑） |
| Python 等价对照（Diff / 门禁） | 通过（夹具由原 Python 实现生成） |
| `npm run check` | 0 问题 |
| PowerShell 语法 + 纯 ASCII | 两个脚本均 0 错误 / 0 非 ASCII 字节 |
| `git status` | 干净 |

**最终提交**：本轮 P3 收口提交，`git log -1 --oneline` 的首行即以 `P3: 安装/回滚脚本 …` 开头。
（这里不写死短哈希：改写本文件本身会产生新提交，写死必然自我失效。）

## 7. 明确未验证的部分

1. **真机安装未做**：本轮不碰运行中的 profile，所以「装进去后面板长什么样、派单能不能真跑」仍属未验证；
   第 5 节的清单就是为此设计的。
2. **`install-local` 的写入路径只做过 dry-run**：备份、JSON/YAML 编辑、`pnpm install` 三段代码没在真 profile 上执行过。
   首次真机会验证它们；脚本的单点失败都会在输出里给出 `ERROR` 与备份路径。
3. **跨平台未覆盖**：`.ps1` 只面向 Windows。macOS/Linux 等价脚本未提供（本插件其余部分与平台无关）。

## 8. 复现

```powershell
npm run check                                  # 发布前自查
npm run test:sandboxed                         # 80 条测试
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1 -DryRun
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1 -DryRun
```
