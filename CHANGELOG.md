# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-11-27

### Added
- **Codex Studio (Zero-CDP OpenAI Codex App Workbench)** (`sidecars/control_panel/` + `lib/codex_stream.mjs`):
  - **Compact Card Stream**: Streams `transcript_full.jsonl` in bounded `O(1)` tail chunks into user prompt cards, collapsible `Thought · Xs` reasoning chips, `$ command` terminal cards with exit codes and stdout preview, inline red/green unified File Diff cards (`+N -M`) with 1-click file opening (`sidecar.ui.toggleAuxPane`), coalesced tool pills, and pinned live step checklists.
  - **Full-Loop Codex Composer (`>`)**: Interactive bottom composer powered by official `window.sidecar.agent.sendMessage()` and `startConversation()`, supporting direct replies or spawning parallel tasks (`+ New`), plus a responsive left task rail in wide/sidebar layouts.
  - **Real Context & Prompt Cache TTL Status Bar**: Displays active model, context footprint (`input_tokens + cache_read_tokens`), cache hit percentage, and live 1-second cache freshness countdown (`<3m Hot`, `3-4m Warm`, `4-5m Expiring`, `>=5m Cold`).
  - **Dual Official Sidecar Entrypoints**: Registered both `SIDECAR_UI_ENTRYPOINT_AUX_PANE` (`/`) and `SIDECAR_UI_ENTRYPOINT_SIDEBAR` (`/?view=sidebar`) in `sidecar.json` without CDP injection or client binary patching.
  - Preserved all **Live Progress** per-session/global/threshold controls inside the top header `⚙ Mode` drawer.
- Expanded `test/verify.mjs` to 6 hermetic test suites covering `/api/stream`, compact unified diff computation, and transcript stream parsing.

## [1.3.0] - 2026-11-27

### Added
- Open-sourced as `CodexStyle-agy-plugin` with native repository-root layout (`plugin.json` + `hooks.json`) so `agy plugin install https://github.com/frees1a-xxx/CodexStyle-agy-plugin` works out of the box.
- Added SemVer version management CLI (`scripts/version_manager.mjs` with `check` and `bump`) synchronizing `plugin.json`, `package.json`, `sidecars/control_panel/package.json`, `sidecars/control_panel/sidecar.json`, and `CHANGELOG.md`.
- Added cross-platform release bundler (`scripts/build_release_zip.mjs`) and GitHub Actions workflows (`.github/workflows/ci.yml` and `.github/workflows/release.yml`).
- Added MIT `LICENSE`, `.gitignore`, `.gitattributes`, and `-SyncCli` / `--sync-cli` mirroring in `install.ps1` and `install.sh`.
- Added dynamic install-directory URI resolution (`version`, `pluginDir`, `links.customization`, `links.sidecar`) in `scripts/progress_cli.mjs` and `skills/progress/SKILL.md`.

### Changed
- Made `test/verify.mjs` fully hermetic across local dev and CI runners (synthetic temp `appData`, automatic `sidecar_sdk` mock loader when running outside Antigravity desktop, and a new version/manifest validation suite).

## [1.2.0] - 2026-11-26

### Added
- Plan→Execute phase continuity guidelines in `rules/AGENTS.md` (`update_focus` during exploration, summary on `exit_plan_mode`, immediate `update_steps` on first edit/test batch).
- Anti-anchoring guardrail prohibiting unverified root-cause speculation in mid-turn progress commentary.
- Automatic Homebrew/nvm/fnm/volta `node` binary resolution in `install.sh` for macOS/Linux GUI launches.

### Changed
- Raised default silent-streak nudge threshold to `5` steps to maximize KV-cache reuse during normal multi-step turns.

## [1.1.0] - 2026-11-25

### Added
- `O(1)` 256 KB tail reader (`analyzeCurrentTurnFast`) in `lib/progress_core.mjs`.
- Automatic read-only SQLite subagent/swarm-worker exemption (`isSubagentConversation`).
- `MAX_NUDGES_PER_TURN = 2` cap and 30-day TTL `pruneStaleSessions` cleanup.

## [1.0.0] - 2026-11-24

### Added
- Initial release with `rules/AGENTS.md`, `PreInvocation` hook (`hooks/progress_hook.mjs`), `/progress` slash command skill, and `Live Progress` sidecar control panel.
