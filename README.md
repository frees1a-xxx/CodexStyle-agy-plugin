# CodexStyle-agy-plugin (`Codex Studio & Live Progress`)

> **Use Antigravity (`agy`) in OpenAI Codex App style — 100% 官方原生 API、零 CDP 注入**  
> 在 **Zero-CDP（零封号风险、不改客户端安装包）** 的前提下，为 Google Antigravity 提供原生 **Codex App 紧凑卡片工作台（Codex Studio）** 与 **阶段性中间态播报控制（Live Progress）**。

[![CI](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/actions/workflows/ci.yml)
[![Release](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/releases/tag/v2.0.0)](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/releases)

---

## 核心特性（v2.0.0）

### 1. Codex Studio — 零 CDP 原生 Codex App 交互工作台
同时挂载于 **右侧辅助栏（Aux Pane）** 与 **左侧边栏全屏/宽屏模式（Sidebar `/?view=sidebar`）**：
- **紧凑卡片流（Compact Card Stream）**：自动流式解析本地 `transcript_full.jsonl`，还原 Codex App 视觉质感：
  - **`$ command` 终端卡片**：实时显示 Shell 命令、退出状态（`✓ 0` / `✕ code` / `● running`）与可折叠输出预览；
  - **内联红绿 Diff 卡片（`[M]` / `[A]` + `+N -M`）**：自动对比 `edit_file` / `write_file` 变动行，点击文件名调用官方接口直接打开源码视图；
  - **可折叠推理芯片（`✻ Thought · Xs`）** 与 **钉选任务清单（`☑ 3/5 步骤`）**；
  - **同类检索工具胶囊聚合**（`Read` / `Web` / `Subagent` 紧凑同行显示）。
- **闭环交互输入框（`>` Composer）**：基于官方 `window.sidecar.agent.sendMessage` / `startConversation`，支持直接在工作台发指令给当前会话，或一键切换 **`+ 新建并行任务`**。
- **真实上下文 & Prompt Cache 倒计时状态栏**：底栏实时展示当前模型、上下文 Token 占用与缓存命中率，以及 **1 秒刷新的 Cache 保活倒计时**（`<3m 绿 · 3~4m 黄 · 4~5m 红 · ≥5m 冷`）。
- **宽屏/侧栏多任务列表（Task Rail）**：左侧并行会话切换栏实时标出运行中任务脉冲绿点，点击秒切。

### 2. Live Progress — 聊天框原生分段播报开关（零能力损伤）
- **保持并发与批处理效率**：禁止拆分独立工具往返，在并行批次中顺带附带 1~2 句进展；
- **防锚定护栏（Anti-Anchoring）**：严禁猜测未验证根因，只陈述已确认事实；
- **KV-Cache 友好**：默认静默提醒阈值 `5` 步，正常遵循规则的回合全程零钩子注入，并自动豁免后台 `Subagent` / `Swarm Worker`；
- **随时一键开关**：支持顶部 **`⚙ 标准播报`** 抽屉、聊天框 `/progress` 斜杠命令或插件总开关切换当前会话/全局模式。

---

## 导入到 Antigravity (`agy`) 的 4 种方式

本仓库根目录直接包含原生插件清单（`plugin.json`、`hooks.json`、`rules/`、`skills/`、`sidecars/`），支持 **`agy` CLI**、**Antigravity App**、**Antigravity IDE** 全平台开箱即用。

### 方式 1：`agy` CLI 直接通过 GitHub 导入（推荐）

```bash
# 直接从 GitHub 仓库导入安装
agy plugin install https://github.com/frees1a-xxx/CodexStyle-agy-plugin

# 查看已安装插件列表
agy plugin list

# 按需全局启停（插件名在 plugin.json 中为 live-progress）
agy plugin disable live-progress
agy plugin enable live-progress

# 卸载
agy plugin uninstall live-progress
```

### 方式 2：`git clone` 后本地导入

```bash
git clone https://github.com/frees1a-xxx/CodexStyle-agy-plugin.git
agy plugin install ./CodexStyle-agy-plugin
```

或在 `agy` 交互式终端输入 `/plugin install ./CodexStyle-agy-plugin`。

### 方式 3：Antigravity App / IDE 一键脚本安装（支持 Release Zip）

从 [Releases](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/releases) 下载 `CodexStyle-agy-plugin-v2.0.0.zip` 解压，或在仓库目录执行：

- **Windows（PowerShell / 双击 `install.bat`）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
  # 如需同时镜像同步到 ~/.gemini/antigravity-cli/plugins/live-progress，可附加：
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -SyncCli
  ```
- **macOS / Linux**：
  ```bash
  chmod +x ./install.sh && ./install.sh
  # macOS/Linux 会自动探测 Homebrew / nvm / fnm / volta 的 node 绝对路径写入 hooks.json
  ```

安装位置为 `~/.gemini/config/plugins/live-progress`，Antigravity 会自动发现并热加载，无需手工修改 `config.json`。

### 方式 4：仅在当前项目生效（Workspace 插件）

将本仓库目录放置到工作区根目录的 `.agents/plugins/live-progress` 即可仅对当前仓库生效。

---

## 日常使用：`/progress` 斜杠命令

| 命令 | 作用 |
| :--- | :--- |
| `/progress` | 查看当前会话模式、全局默认与静默阈值统计 |
| `/progress on` | 仅当前会话开启 **标准阶段播报** (`standard`) |
| `/progress detailed` | 仅当前会话开启 **高频详细播报** (`detailed`，每 1~2 步播报一句) |
| `/progress off` | 仅当前会话关闭播报，恢复默认折叠 (`off`) |
| `/progress reset` | 当前会话恢复跟随全局默认 (`inherit`) |
| `/progress global on\|detailed\|off` | 修改全局默认模式（对未单独覆写的会话生效） |
| `/progress threshold <2..10>` | 调整防黑盒连续静默步数提醒阈值（默认 `5` 步） |

---

## 版本管理与发版流程（SemVer）

本项目遵循 [Semantic Versioning 2.0.0](https://semver.org/) 与 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，由 `scripts/version_manager.mjs` 统一维护并校验 5 处版本号同步：

```bash
npm run version:check            # 校验清单字段、版本号与 CHANGELOG 一致性
npm test                         # 运行全部 6 组无外部依赖自动化测试
npm run version:bump -- minor    # 一键升版（patch | minor | major | X.Y.Z）
npm run build:zip                # 构建 dist/CodexStyle-agy-plugin-vX.Y.Z.zip
```

推送分支后再单独推送 `v*.*.*` 标签（`git push origin main && git push origin vX.Y.Z`），`.github/workflows/release.yml` 会自动运行全量校验、打包并发布到 GitHub Releases。

---

## License

[MIT](./LICENSE) © 2026 [frees1a-xxx](https://github.com/frees1a-xxx)
