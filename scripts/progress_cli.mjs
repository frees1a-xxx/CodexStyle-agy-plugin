#!/usr/bin/env node
/**
 * @fileoverview CLI utility backing the `/progress` skill for `live-progress`.
 *
 * Subcommands:
 *   status [--conv <id>] [--store-dir <dir>]
 *   set    [--conv <id>] [--session inherit|standard|detailed|off] [--global standard|detailed|off] [--threshold <2..10>] [--store-dir <dir>]
 */

import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeTranscriptProgress,
  getEffectiveStatus,
  getStoreDir,
  ID_RE,
  resolveAppData,
  readState,
  updateConfig,
} from '../lib/progress_core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(__dirname);
const PLUGIN_DIR = basename(PLUGIN_ROOT);

function readPluginVersion() {
  try {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf-8'));
    return typeof manifest?.version === 'string' && manifest.version.trim() ? manifest.version.trim() : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function buildLinks(pluginDir) {
  return {
    customization: `customization://${pluginDir}`,
    sidecar: `sidecar://${pluginDir}/control_panel/`,
  };
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const subcommand = args[0] && !args[0].startsWith('-') ? args.shift() : 'status';
  const flags = {};

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx > 2) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else {
      const k = token.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[k] = next;
        i += 1;
      } else {
        flags[k] = true;
      }
    }
  }
  return { subcommand, flags };
}

const MODE_LABELS = {
  inherit: '跟随全局 (inherit)',
  standard: '标准阶段播报 (standard)',
  detailed: '高频详细播报 (detailed)',
  off: '关闭静默折叠 (off)',
};

function formatSummary(convId, status) {
  const parts = [
    `当前生效模式：${MODE_LABELS[status.effectiveMode] || status.effectiveMode}`,
    `全局默认：${MODE_LABELS[status.globalMode] || status.globalMode}`,
    `防黑盒阈值：连续 ${status.thresholdForSession} 步静默触发提醒`,
  ];
  if (convId) {
    parts.splice(1, 0, `当前会话设置：${MODE_LABELS[status.sessionOverride] || status.sessionOverride}`);
  }
  return parts.join(' · ');
}

async function main() {
  const { subcommand, flags } = parseArgs(process.argv);
  const rawConv = String(flags.conv || process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim();
  const convId = ID_RE.test(rawConv) ? rawConv : '';
  const storeDirOverride = typeof flags['store-dir'] === 'string' ? flags['store-dir'] : '';

  const appData = resolveAppData(convId);
  const storeDir = getStoreDir(appData, storeDirOverride);
  const pluginVersion = readPluginVersion();
  const links = buildLinks(PLUGIN_DIR);

  if (subcommand === 'help') {
    console.log(
      JSON.stringify(
        {
          usage: [
            'node progress_cli.mjs status [--conv <id>]',
            'node progress_cli.mjs set [--conv <id>] [--session inherit|standard|detailed|off] [--global standard|detailed|off] [--threshold <2..10>]',
          ],
        },
        null,
        2,
      ),
    );
    return;
  }

  if (subcommand === 'status') {
    const state = readState(storeDir);
    const status = getEffectiveStatus(state, convId);
    const telemetry = analyzeTranscriptProgress(appData, convId);
    console.log(
      JSON.stringify(
        {
          ok: true,
          version: pluginVersion,
          pluginDir: PLUGIN_DIR,
          links,
          conversationId: convId || null,
          ...status,
          telemetry,
          summary: formatSummary(convId, status),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (subcommand === 'set') {
    const patch = { convId };
    if (typeof flags.session === 'string') patch.sessionMode = flags.session.trim();
    if (typeof flags.global === 'string') patch.globalMode = flags.global.trim();
    if (flags.threshold !== undefined && flags.threshold !== true) {
      patch.silentThreshold = Number(flags.threshold);
    }

    const { status } = updateConfig(storeDir, patch);
    const telemetry = analyzeTranscriptProgress(appData, convId);
    console.log(
      JSON.stringify(
        {
          ok: true,
          version: pluginVersion,
          pluginDir: PLUGIN_DIR,
          links,
          conversationId: convId || null,
          ...status,
          telemetry,
          summary: formatSummary(convId, status),
        },
        null,
        2,
      ),
    );
    return;
  }

  throw new Error(`Unknown subcommand: ${subcommand}`);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
