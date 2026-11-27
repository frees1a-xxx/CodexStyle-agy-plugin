---
name: progress
description: >-
  Toggle or inspect Codex/Claude-style live intermediate progress updates
  (per-session or globally). Activate when the user runs /progress or asks to
  turn intermediate progress commentary on/off, switch to detailed mode, or
  adjust the silent-streak threshold.
---

# `/progress` — Live Progress Toggle

Use this skill when the user runs `/progress` or asks to turn intermediate
progress commentary on/off in the current session or globally.

## Locate the CLI script

Resolve `scripts/progress_cli.mjs` relative to the plugin root (two levels up
from this `SKILL.md`, i.e. `<plugin_root>/scripts/progress_cli.mjs`), and read
the current `Conversation ID` from `<user_information>`.

## Parse user intent

Map the user's words after `/progress` to CLI flags:
- No arguments / `status` -> `status --conv "<conversation_id>"`
- `on` / `standard` -> `set --conv "<conversation_id>" --session standard`
- `detailed` / `verbose` -> `set --conv "<conversation_id>" --session detailed`
- `off` / `quiet` -> `set --conv "<conversation_id>" --session off`
- `reset` / `inherit` -> `set --conv "<conversation_id>" --session inherit`
- `global on` / `global standard` -> `set --conv "<conversation_id>" --global standard`
- `global detailed` -> `set --conv "<conversation_id>" --global detailed`
- `global off` -> `set --conv "<conversation_id>" --global off`
- `threshold <N>` -> `set --conv "<conversation_id>" --threshold <N>`

Run:
```bash
node "<plugin_root>/scripts/progress_cli.mjs" <subcommand_and_flags>
```

Report the returned `summary` clearly in the user's language, along with
`[Live Progress](<links.sidecar>)` (if the sidecar is enabled/running) and
`[<pluginDir>](<links.customization>)` using the exact `pluginDir` and `links`
fields returned by `progress_cli.mjs`.
Immediately honor the newly chosen mode for the rest of this turn and future
turns.
