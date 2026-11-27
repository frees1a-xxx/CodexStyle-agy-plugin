# CodexStyle-agy-plugin (`live-progress`)

> **Use Antigravity (`agy`) in Codex & Claude style** — 让 Google Antigravity 在多步骤任务中像 Codex CLI / Claude Code 一样**边跑边分段播报中间进展**，并在任意会话随时开关。

[![CI](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/actions/workflows/ci.yml)

---

## 为什么需要这个插件？

Antigravity 默认倾向于把所有工具调用折叠进进度条，最后再统一吐出大段结论，排查慢或跑 50+ 步时体验接近“黑盒”。  
**`live-progress`** 在**不削弱模型推理与工具批处理能力**的前提下，通过规则 + 轻量级钩子 + 快捷开关面板实现平滑的阶段性透明输出：

- **保持并发与批处理效率**：明确禁止把独立工具拆成多次往返来“凑播报”，只在同一轮并行工具调用中顺带输出 1–2 句进度说明。
- **Plan → Execute 无缝衔接**：规划阶段首次调研即带出简短进展；`exit_plan_mode` 附带总结；执行阶段首轮修改直接并行更新 `update_steps`。
- **防锚定护栏（Anti-Anchoring）**：严禁在中间态猜测未验证根因，只汇报已完成工具确认过的事实或下一步要查的目标。
- **KV-Cache 友好 & 零冗余注入**：默认阈值为连续 **5** 个静默工具轮次；正常遵循规则的会话全程零 `PreInvocation` 注入，不破坏前缀缓存。
- **子代理自动豁免**：通过只读检查 `conversation_summaries.db`，跳过后台 `Subagent` / `Swarm Worker`，防止噪音。
- **3 种随时开关方式**：`/progress` 斜杠命令、右侧 `Live Progress` Sidecar 控制面板、或 Antigravity Customizations 全局启用/停用。

---

## 导入到 Antigravity (`agy`) 的 4 种方式

本仓库根目录直接包含原生插件清单（`plugin.json`、`hooks.json`、`rules/`、`skills/`、`sidecars/`），支持 **`agy` CLI**、**Antigravity App**、**Antigravity IDE** 全平台开箱即用。

### 方式 1：`agy` CLI 直接通过 GitHub 导入（最推荐）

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

### 方式 2：`git clone` 后通过 `agy` 本地导入或 TUI `/plugin` 安装

```bash
git clone https://github.com/frees1a-xxx/CodexStyle-agy-plugin.git
agy plugin install ./CodexStyle-agy-plugin
```

或在 `agy` 交互式终端内直接输入：

```text
/plugin install ./CodexStyle-agy-plugin
```

### 方式 3：Antigravity App / IDE 一键脚本安装（支持 Release Zip）

从 [Releases](https://github.com/frees1a-xxx/CodexStyle-agy-plugin/releases) 下载 `CodexStyle-agy-plugin-vX.Y.Z.zip` 解压，或在仓库目录执行：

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
  # 如需同时同步到 ~/.gemini/antigravity-cli/plugins/live-progress：
  ./install.sh --sync-cli
  ```

安装位置为 `~/.gemini/config/plugins/live-progress`，Antigravity 会自动发现并热加载，无需手工修改 `~/.gemini/config/config.json`。

### 方式 4：仅在当前项目生效（Workspace 插件）

将本仓库目录复制或链接到工作区根目录的 `.agents/plugins/live-progress`（确保该目录下直接有 `plugin.json` 与 `hooks.json`）。

---

## 日常使用与随时开关

### 1. 任意会话聊天框 `/progress` 命令

| 命令 | 作用 |
| :--- | :--- |
| `/progress` | 查看当前会话模式、全局默认与静默阈值统计 |
| `/progress on` | 仅当前会话开启 **标准阶段播报** (`standard`) |
| `/progress detailed` | 仅当前会话开启 **高频详细播报** (`detailed`，每 1~2 步播报一句) |
| `/progress off` | 仅当前会话关闭播报，恢复默认折叠 (`off`) |
| `/progress reset` | 当前会话恢复跟随全局默认 (`inherit`) |
| `/progress global on\|detailed\|off` | 修改全局默认模式（对未单独覆写的会话生效） |
| `/progress threshold <2..10>` | 调整防黑盒连续静默步数提醒阈值（默认 `5` 步） |

### 2. 右侧 `Live Progress` 控制面板（Sidecar UI）

在 Antigravity App 右侧辅助栏点击 `+` → **Live Progress**，即可：
- 下拉切换任意近期会话，单独设定该会话的播报模式；
- 调整全局默认开关与「防黑盒阈值」滑块（2 ~ 10 步）；
- 实时查看对话轮次、工具批次、已穿插播报数与当前连续静默步数。

---

## 插件结构

```text
CodexStyle-agy-plugin/
├── plugin.json                  # Antigravity 原生插件清单 (name: "live-progress")
├── hooks.json                   # PreInvocation 钩子声明
├── rules/AGENTS.md              # Codex/Claude 风格中间态播报规则与防锚定护栏
├── skills/progress/SKILL.md     # /progress 斜杠命令 Skill
├── hooks/progress_hook.mjs      # PreInvocation 运行时静默检测与轻量提示
├── lib/progress_core.mjs        # 状态管理、O(1) 256KB 尾部扫描、子代理 SQLite 判定
├── scripts/
│   ├── progress_cli.mjs         # /progress 底层配置与遥测 CLI
│   ├── version_manager.mjs      # SemVer 校验与一键发版同步工具
│   └── build_release_zip.mjs    # 跨平台 Release 打包脚本
├── sidecars/control_panel/      # Live Progress 辅助栏控制面板（Node HTTP + UI）
├── test/verify.mjs              # 5 组无外部依赖端到端自检测试
├── install.ps1 / .bat / .sh     # 跨平台原地覆盖安装脚本
├── CHANGELOG.md                 # Keep a Changelog 版本变更记录
└── .github/workflows/           # CI (Win/macOS/Ubuntu) 与 Tag 自动 Release 工作流
```

---

## 版本管理与发版流程（SemVer）

本项目遵循 [Semantic Versioning 2.0.0](https://semver.org/) 与 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。所有清单版本号均由 `scripts/version_manager.mjs` 统一维护，确保以下 5 处严格同步：

1. `plugin.json` (`version`)
2. `package.json` (`version`)
3. `sidecars/control_panel/package.json` (`version`)
4. `sidecars/control_panel/sidecar.json` (`description` 中的 `(vX.Y.Z)`)
5. `CHANGELOG.md` (`## [X.Y.Z]` 章节头)

### 常用维护命令

```bash
# 1. 校验所有清单版本一致、plugin.json 字段合规及 CHANGELOG 完整性
npm run version:check

# 2. 运行全部 5 组自动化测试（状态/钩子/Sidecar+CLI/尾部扫描/版本校验）
npm test

# 3. 一键升级版本（支持 patch | minor | major 或指定 X.Y.Z）
npm run version:bump -- patch

# 4. 本地构建可分发的 Release 压缩包 -> dist/CodexStyle-agy-plugin-vX.Y.Z.zip
npm run build:zip
```

### 发布新版本（触发 GitHub Actions 自动 Release）

```bash
npm run version:bump -- minor   # 或 patch / major / 1.4.0
# 编辑 CHANGELOG.md 补充本次更新内容，然后：
npm test
git add -A && git commit -m "chore(release): v1.4.0"
git tag -a v1.4.0 -m "Release v1.4.0"
git push origin main --follow-tags
```

推送 `v*.*.*` 标签后，`.github/workflows/release.yml` 会自动执行：
1. 校验 Git Tag 与 `plugin.json` 版本严格一致；
2. 运行 `npm test` 全部自检；
3. 打包 `CodexStyle-agy-plugin-vX.Y.Z.zip`（含 POSIX 权限与可执行标志）并自动创建 GitHub Release 上传附件。

---

## License

[MIT](./LICENSE) © 2026 [frees1a-xxx](https://github.com/frees1a-xxx)
