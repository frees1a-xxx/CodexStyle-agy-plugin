/**
 * @fileoverview Sidecar backend for `Codex Studio` & `Live Progress` panel (`v2.0.0`).
 *
 * Exposes:
 *   GET  /api/conversations - Recent conversations for session switcher & task rail
 *   GET  /api/state         - Current session/global config + live telemetry
 *   GET  /api/stream        - Codex App compact card stream ($ commands, diffs, thoughts, cache TTL)
 *   POST /api/config        - Token-protected endpoint to update toggles
 */

import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { readCodexStream } from '../../lib/codex_stream.mjs';
import {
  analyzeTranscriptProgress,
  getEffectiveStatus,
  getStoreDir,
  ID_RE,
  listRecentConversations,
  oneLine,
  readState,
  resolveAppData,
  updateConfig,
} from '../../lib/progress_core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CORE_PATH = join(__dirname, '..', '..', 'lib', 'progress_core.mjs');
const STREAM_PATH = join(__dirname, '..', '..', 'lib', 'codex_stream.mjs');
const MAIN_PATH = join(__dirname, 'main.mjs');

const STATIC_FILES = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

function safeStatKey(filePath) {
  try {
    const s = statSync(filePath);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return '0';
  }
}

async function resolveActiveConvId(requestedConvId, app) {
  const candidate = String(requestedConvId || app.config.conversationId || '').trim();
  if (candidate && ID_RE.test(candidate)) {
    return candidate;
  }
  const appData = resolveAppData('');
  const recent = await listRecentConversations(appData, 1);
  return recent[0]?.conversationId || '';
}

function buildStateEtag(appData, storeDir, convId) {
  const stateKey = safeStatKey(join(storeDir, 'state.json'));
  const transcriptKey = convId
    ? safeStatKey(join(appData, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'))
    : '0';
  return `${convId}|${stateKey}|${transcriptKey}`;
}

function buildStreamEtag(appData, storeDir, convId) {
  const stateKey = safeStatKey(join(storeDir, 'state.json'));
  if (!convId) return `|${stateKey}|0|0`;
  const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
  const fullKey = safeStatKey(join(logsDir, 'transcript_full.jsonl'));
  const compactKey = safeStatKey(join(logsDir, 'transcript.jsonl'));
  return `${convId}|${stateKey}|${fullKey}|${compactKey}`;
}

const telemetryCache = new Map();
function getCachedTelemetry(appData, convId) {
  if (!convId || !ID_RE.test(convId)) {
    return analyzeTranscriptProgress(appData, convId);
  }
  const tKey = safeStatKey(join(appData, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'));
  const cached = telemetryCache.get(convId);
  if (cached && cached.tKey === tKey) {
    return cached.telemetry;
  }
  const telemetry = analyzeTranscriptProgress(appData, convId);
  if (telemetryCache.size > 64) telemetryCache.clear();
  telemetryCache.set(convId, { tKey, telemetry });
  return telemetry;
}

const streamCache = new Map();
function getCachedStream(appData, convId) {
  if (!convId || !ID_RE.test(convId)) {
    return readCodexStream(appData, convId);
  }
  const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
  const key = `${safeStatKey(join(logsDir, 'transcript_full.jsonl'))}|${safeStatKey(join(logsDir, 'transcript.jsonl'))}`;
  const cached = streamCache.get(convId);
  if (cached && cached.key === key) {
    return cached.stream;
  }
  const stream = readCodexStream(appData, convId);
  if (streamCache.size > 32) streamCache.clear();
  streamCache.set(convId, { key, stream });
  return stream;
}

async function resolveConvTitle(appData, convId) {
  if (!convId || !ID_RE.test(convId)) return 'Codex Studio';
  const list = await listRecentConversations(appData, 50);
  const hit = list.find((c) => c.conversationId === convId);
  return hit?.title || `Session ${convId.slice(0, 8)}`;
}

const app = new SidecarApp();

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

for (const [route, [file, contentType]] of Object.entries(STATIC_FILES)) {
  app.api(
    route,
    () => new Response(readFileSync(join(__dirname, file), 'utf-8'), { contentType }),
    'GET',
  );
}

app.api(
  '/api/conversations',
  async (data) => {
    const defaultConvId = String(app.config.conversationId || '').trim();
    const appData = resolveAppData(defaultConvId);
    const limit = Number(data?.limit) || 30;
    const conversations = await listRecentConversations(appData, limit);
    return {
      defaultConversationId: defaultConvId,
      conversations,
    };
  },
  'GET',
);

app.api(
  '/api/state',
  async (data) => {
    const convId = await resolveActiveConvId(data?.conversationId, app);
    const appData = resolveAppData(convId);
    const storeDir = getStoreDir(appData);
    const etag = buildStateEtag(appData, storeDir, convId);
    if (data?.etag && data.etag === etag) {
      return { conversationId: convId || null, unchanged: true, etag };
    }

    const state = readState(storeDir);
    const status = getEffectiveStatus(state, convId);
    const telemetry = getCachedTelemetry(appData, convId);
    const title = await resolveConvTitle(appData, convId);

    return {
      conversationId: convId || null,
      hostConversationId: String(app.config.conversationId || '').trim(),
      title: oneLine(title, 64),
      status,
      telemetry,
      etag,
    };
  },
  'GET',
);

app.api(
  '/api/stream',
  async (data) => {
    const convId = await resolveActiveConvId(data?.conversationId, app);
    const appData = resolveAppData(convId);
    const storeDir = getStoreDir(appData);
    const etag = buildStreamEtag(appData, storeDir, convId);
    if (data?.etag && data.etag === etag) {
      return { conversationId: convId || null, unchanged: true, etag };
    }

    const state = readState(storeDir);
    const status = getEffectiveStatus(state, convId);
    const telemetry = getCachedTelemetry(appData, convId);
    const stream = getCachedStream(appData, convId);
    const title = await resolveConvTitle(appData, convId);

    return {
      conversationId: convId || null,
      hostConversationId: String(app.config.conversationId || '').trim(),
      title: oneLine(title, 64),
      status,
      telemetry,
      stream,
      etag,
    };
  },
  'GET',
);

app.api(
  '/api/config',
  async (data) => {
    const convId = await resolveActiveConvId(data?.conversationId, app);
    const appData = resolveAppData(convId);
    const storeDir = getStoreDir(appData);

    const patch = {};
    if (convId) patch.convId = convId;
    if (data?.sessionMode !== undefined) patch.sessionMode = data.sessionMode;
    if (data?.globalMode !== undefined) patch.globalMode = data.globalMode;
    if (data?.silentThreshold !== undefined) patch.silentThreshold = data.silentThreshold;

    const { status } = updateConfig(storeDir, patch);
    const telemetry = getCachedTelemetry(appData, convId);
    const etag = buildStateEtag(appData, storeDir, convId);

    return {
      ok: true,
      conversationId: convId || null,
      status,
      telemetry,
      etag,
    };
  },
  'POST',
);

// Self-watch backend source files for seamless restarts under `restart_policy: "always"`.
const initialMtimes = {
  main: safeStatKey(MAIN_PATH),
  core: safeStatKey(CORE_PATH),
  stream: safeStatKey(STREAM_PATH),
};
const reloadTimer = setInterval(() => {
  if (
    safeStatKey(MAIN_PATH) !== initialMtimes.main ||
    safeStatKey(CORE_PATH) !== initialMtimes.core ||
    safeStatKey(STREAM_PATH) !== initialMtimes.stream
  ) {
    clearInterval(reloadTimer);
    console.log('[live-progress] backend source updated on disk; restarting sidecar');
    Promise.resolve(app.close())
      .catch(() => {})
      .finally(() => process.exit(0));
  }
}, 2000);
reloadTimer.unref();

app.run();
