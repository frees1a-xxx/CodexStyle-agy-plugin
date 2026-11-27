#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_ROOT="${HOME}/.gemini/config/plugins/live-progress"
SYNC_CLI=0

for arg in "$@"; do
  case "${arg}" in
    --sync-cli)
      SYNC_CLI=1
      ;;
    *)
      TARGET_ROOT="${arg}"
      ;;
  esac
done

# Resolve absolute `node` path across standard, Homebrew, nvm, fnm, and volta paths
# so GUI-launched Antigravity (minimal /usr/bin:/bin PATH) can execute hooks.json reliably.
resolve_node_bin() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi

  local candidates=(
    "/opt/homebrew/bin/node"
    "/usr/local/bin/node"
    "${HOME}/.volta/bin/node"
    "${HOME}/.fnm/current/bin/node"
  )
  for c in "${candidates[@]}"; do
    if [ -x "${c}" ]; then
      echo "${c}"
      return 0
    fi
  done

  if [ -d "${HOME}/.nvm/versions/node" ]; then
    local latest_nvm
    latest_nvm="$(find "${HOME}/.nvm/versions/node" -maxdepth 3 -type f -name node -perm -111 2>/dev/null | sort -V | tail -n 1 || true)"
    if [ -n "${latest_nvm}" ] && [ -x "${latest_nvm}" ]; then
      echo "${latest_nvm}"
      return 0
    fi
  fi

  return 1
}

NODE_BIN="$(resolve_node_bin || true)"

copy_plugin_in_place() {
  local dest_root="$1"
  mkdir -p "${dest_root}"

  for file in package.json plugin.json hooks.json README.md LICENSE CHANGELOG.md; do
    if [ -f "${SCRIPT_DIR}/${file}" ]; then
      cp -f "${SCRIPT_DIR}/${file}" "${dest_root}/${file}"
    fi
  done

  for dir in assets rules lib hooks scripts skills sidecars; do
    if [ -d "${SCRIPT_DIR}/${dir}" ]; then
      mkdir -p "${dest_root}/${dir}"
      cp -Rf "${SCRIPT_DIR}/${dir}/." "${dest_root}/${dir}/"
    fi
  done

  if [ -n "${NODE_BIN}" ] && [ -f "${dest_root}/hooks.json" ]; then
    "${NODE_BIN}" -e '
      const fs = require("node:fs");
      const [hooksPath, nodeBin] = process.argv.slice(1);
      const data = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
      const handler = data?.["live-progress-monitor"]?.PreInvocation?.[0];
      if (handler) {
        handler.command = `"${nodeBin}" hooks/progress_hook.mjs`;
        fs.writeFileSync(hooksPath, JSON.stringify(data, null, 2) + "\n", "utf8");
      }
    ' "${dest_root}/hooks.json" "${NODE_BIN}"
  fi
}

copy_plugin_in_place "${TARGET_ROOT}"
if [ -n "${NODE_BIN}" ]; then
  echo "Resolved hook runtime node binary: ${NODE_BIN}"
fi
echo "Installed/updated live-progress plugin in-place at: ${TARGET_ROOT}"

CLI_PLUGINS_DIR="${HOME}/.gemini/antigravity-cli/plugins"
if [ "${SYNC_CLI}" -eq 1 ] || [ -d "${CLI_PLUGINS_DIR}" ]; then
  CLI_TARGET="${CLI_PLUGINS_DIR}/live-progress"
  copy_plugin_in_place "${CLI_TARGET}"
  echo "Synced live-progress plugin for agy CLI at: ${CLI_TARGET}"
fi
