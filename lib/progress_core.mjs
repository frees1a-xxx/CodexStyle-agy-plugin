/**
 * @fileoverview Core state management and transcript progress telemetry for `live-progress`.
 */

import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const VALID_GLOBAL_MODES = ['standard', 'detailed', 'off'];
export const VALID_SESSION_MODES = ['inherit', 'standard', 'detailed', 'off'];
export const MAX_NUDGES_PER_TURN = 2;

const INHERIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_INHERIT_SESSIONS = 200;
const MAX_OVERRIDE_SESSIONS = 500;

export const DEFAULT_STATE = {
  version: 1,
  globalMode: 'standard',
  silentThreshold: 5,
  sessions: {},
};

function safeReaddir(dirPath) {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

function safeReadText(filePath) {
  try {
    return readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

function safeJsonParse(text, fallback = null) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function oneLine(text, maxLen = 72) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : s;
}

export function writeJsonAtomic(filePath, data) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(filePath)}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`);
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  renameSync(tmpPath, filePath);
}

export function resolveAppData(convId = '', hints = {}) {
  if (hints.storeRoot) return hints.storeRoot;
  if (hints.appData) return hints.appData;

  if (hints.transcriptPath) {
    for (let d = dirname(hints.transcriptPath); d && d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'brain') {
        return dirname(d);
      }
    }
  }

  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execDataDir) {
    for (let d = execDataDir; d && d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'sidecar_data') {
        return dirname(d);
      }
    }
  }

  const geminiRoot = join(homedir(), '.gemini');
  const candidates = safeReaddir(geminiRoot)
    .sort()
    .map((name) => join(geminiRoot, name))
    .filter((dir) => {
      try {
        return statSync(dir).isDirectory() && existsSync(join(dir, 'brain'));
      } catch {
        return false;
      }
    });

  if (convId && ID_RE.test(convId)) {
    const matched = candidates.find((dir) => existsSync(join(dir, 'brain', convId)));
    if (matched) return matched;
  }

  if (candidates.length > 0) return candidates[0];
  return join(geminiRoot, 'antigravity');
}

export function getStoreDir(appData, overrideStoreDir = '') {
  return overrideStoreDir || process.env.LIVE_PROGRESS_STORE_DIR || join(appData, 'plugin_data', 'live-progress');
}

export function clampThreshold(value, fallback = 5) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(2, Math.min(10, Math.round(num)));
}

/**
 * Removes expired `inherit` entries (> 30d) and enforces bounded session map sizes
 * so `state.json` never grows unboundedly.
 */
export function pruneStaleSessions(state, nowMs = Date.now()) {
  if (!state || typeof state !== 'object') return state;
  const rawSessions = state.sessions && typeof state.sessions === 'object' ? state.sessions : {};

  const inheritEntries = [];
  const overrideEntries = [];

  for (const [id, sess] of Object.entries(rawSessions)) {
    if (!sess || typeof sess !== 'object') continue;
    const mode = VALID_SESSION_MODES.includes(sess.mode) ? sess.mode : 'inherit';
    const ts = Date.parse(sess.updatedAt || '');
    const validTs = Number.isFinite(ts) ? ts : 0;

    if (mode === 'inherit') {
      if (validTs > 0 && nowMs - validTs > INHERIT_TTL_MS) continue;
      inheritEntries.push([id, sess, validTs]);
    } else {
      overrideEntries.push([id, sess, validTs]);
    }
  }

  inheritEntries.sort((a, b) => b[2] - a[2]);
  overrideEntries.sort((a, b) => b[2] - a[2]);

  const nextSessions = {};
  for (const [id, sess] of overrideEntries.slice(0, MAX_OVERRIDE_SESSIONS)) {
    nextSessions[id] = sess;
  }
  for (const [id, sess] of inheritEntries.slice(0, MAX_INHERIT_SESSIONS)) {
    nextSessions[id] = sess;
  }

  state.sessions = nextSessions;
  return state;
}

export function readState(storeDir) {
  const statePath = join(storeDir, 'state.json');
  const parsed = safeJsonParse(safeReadText(statePath), null);
  if (!parsed || typeof parsed !== 'object') {
    return {
      version: 1,
      globalMode: DEFAULT_STATE.globalMode,
      silentThreshold: DEFAULT_STATE.silentThreshold,
      sessions: {},
    };
  }

  const globalMode = VALID_GLOBAL_MODES.includes(parsed.globalMode)
    ? parsed.globalMode
    : DEFAULT_STATE.globalMode;
  const silentThreshold = clampThreshold(parsed.silentThreshold, DEFAULT_STATE.silentThreshold);
  const sessions = parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)
    ? { ...parsed.sessions }
    : {};

  return {
    version: 1,
    globalMode,
    silentThreshold,
    sessions,
  };
}

export function getEffectiveStatus(state, convId = '') {
  const globalMode = VALID_GLOBAL_MODES.includes(state?.globalMode)
    ? state.globalMode
    : DEFAULT_STATE.globalMode;
  const silentThreshold = clampThreshold(state?.silentThreshold, DEFAULT_STATE.silentThreshold);
  const sess = convId && state?.sessions?.[convId] ? state.sessions[convId] : null;
  const sessionOverride = VALID_SESSION_MODES.includes(sess?.mode) ? sess.mode : 'inherit';
  const effectiveMode = sessionOverride === 'inherit' ? globalMode : sessionOverride;
  const thresholdForSession = effectiveMode === 'detailed'
    ? Math.min(2, silentThreshold)
    : silentThreshold;

  return {
    globalMode,
    silentThreshold,
    sessionOverride,
    effectiveMode,
    thresholdForSession,
  };
}

export function updateConfig(storeDir, patch = {}) {
  const state = readState(storeDir);

  if (patch.globalMode !== undefined && patch.globalMode !== null && patch.globalMode !== '') {
    if (!VALID_GLOBAL_MODES.includes(patch.globalMode)) {
      throw new Error(`Invalid globalMode: ${patch.globalMode}. Expected one of: ${VALID_GLOBAL_MODES.join(', ')}`);
    }
    state.globalMode = patch.globalMode;
  }

  if (patch.silentThreshold !== undefined && patch.silentThreshold !== null && patch.silentThreshold !== '') {
    state.silentThreshold = clampThreshold(patch.silentThreshold, state.silentThreshold);
  }

  const convId = typeof patch.convId === 'string' ? patch.convId.trim() : '';
  if (patch.sessionMode !== undefined && patch.sessionMode !== null && patch.sessionMode !== '') {
    if (!VALID_SESSION_MODES.includes(patch.sessionMode)) {
      throw new Error(`Invalid sessionMode: ${patch.sessionMode}. Expected one of: ${VALID_SESSION_MODES.join(', ')}`);
    }
    if (!convId || !ID_RE.test(convId)) {
      throw new Error('Valid conversationId (--conv) is required to update per-session mode.');
    }
    const existing = state.sessions[convId] && typeof state.sessions[convId] === 'object'
      ? { ...state.sessions[convId] }
      : {};
    existing.mode = patch.sessionMode;
    existing.updatedAt = new Date().toISOString();
    state.sessions[convId] = existing;
  }

  pruneStaleSessions(state);
  writeJsonAtomic(join(storeDir, 'state.json'), state);
  return {
    state,
    status: getEffectiveStatus(state, convId),
  };
}

function resolveTranscriptPath(appData, convId, explicitTranscriptPath = '') {
  if (explicitTranscriptPath && existsSync(explicitTranscriptPath)) {
    return explicitTranscriptPath;
  }
  if (appData && convId && ID_RE.test(convId)) {
    const candidate = join(appData, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

/**
 * O(1) tail reader for the PreInvocation hook: reads at most the last `tailBytes`
 * (default 256 KB) of `transcript.jsonl` and walks backwards only to the latest
 * `USER_INPUT` turn anchor.
 */
export function analyzeCurrentTurnFast(appData, convId, explicitTranscriptPath = '', tailBytes = 262144) {
  const result = {
    exists: false,
    currentSilentStreak: 0,
    newestStepIndex: -1,
    turnAnchorStepIndex: -1,
  };

  const targetPath = resolveTranscriptPath(appData, convId, explicitTranscriptPath);
  if (!targetPath) return result;

  let fd = null;
  let chunkText = '';
  let startOffset = 0;

  try {
    fd = openSync(targetPath, 'r');
    const stat = fstatSync(fd);
    result.exists = true;
    if (stat.size === 0) return result;

    const readLen = Math.min(stat.size, Math.max(1024, Number(tailBytes) || 262144));
    startOffset = stat.size - readLen;
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const bytes = readSync(fd, buf, totalRead, readLen - totalRead, startOffset + totalRead);
      if (bytes <= 0) break;
      totalRead += bytes;
    }
    chunkText = buf.subarray(0, totalRead).toString('utf-8');
  } catch {
    return result;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }

  // Drop partial leading line when reading from a non-zero offset
  if (startOffset > 0) {
    const firstNl = chunkText.indexOf('\n');
    chunkText = firstNl >= 0 ? chunkText.slice(firstNl + 1) : '';
  }

  const lines = chunkText.split('\n');
  let countingStreak = true;

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    const step = safeJsonParse(line, null);
    if (!step || typeof step !== 'object') continue;

    if (Number.isFinite(step.step_index) && step.step_index > result.newestStepIndex) {
      result.newestStepIndex = step.step_index;
    }

    if (step.source === 'USER_EXPLICIT' && step.type === 'USER_INPUT') {
      result.turnAnchorStepIndex = Number.isFinite(step.step_index) ? step.step_index : -1;
      break;
    }

    if (countingStreak && step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE') {
      const hasTools = Array.isArray(step.tool_calls) && step.tool_calls.length > 0;
      const hasVisibleText = typeof step.content === 'string' && step.content.trim().length > 0;

      if (hasVisibleText) {
        countingStreak = false;
      } else if (hasTools) {
        result.currentSilentStreak += 1;
      }
    }
  }

  return result;
}

/**
 * Checks whether `convId` is an internal subagent/worker conversation (`nesting_depth > 0`
 * or non-empty `parent_conversation_id`) via read-only SQLite lookup.
 */
export async function isSubagentConversation(appData, convId) {
  if (!appData || !convId || !ID_RE.test(convId)) return false;
  const dbPath = join(appData, 'conversation_summaries.db');
  if (!existsSync(dbPath)) return false;

  let db = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare('SELECT nesting_depth, parent_conversation_id FROM conversation_summaries WHERE conversation_id = ?')
      .get(convId);
    if (!row) return false;
    return Number(row.nesting_depth || 0) > 0 || Boolean(row.parent_conversation_id);
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
}

export function analyzeTranscriptProgress(appData, convId, explicitTranscriptPath = '') {
  const result = {
    exists: false,
    totalTurns: 0,
    totalToolBatches: 0,
    interleavedUpdates: 0,
    currentSilentStreak: 0,
    newestStepIndex: -1,
  };

  const targetPath = resolveTranscriptPath(appData, convId, explicitTranscriptPath);
  if (!targetPath) return result;
  const raw = safeReadText(targetPath);
  if (raw == null) return result;
  result.exists = true;

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const step = safeJsonParse(line, null);
    if (!step || typeof step !== 'object') continue;

    if (Number.isFinite(step.step_index) && step.step_index > result.newestStepIndex) {
      result.newestStepIndex = step.step_index;
    }

    if (step.source === 'USER_EXPLICIT' && step.type === 'USER_INPUT') {
      result.totalTurns += 1;
      result.currentSilentStreak = 0;
      continue;
    }

    if (step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE') {
      const hasTools = Array.isArray(step.tool_calls) && step.tool_calls.length > 0;
      const hasVisibleText = typeof step.content === 'string' && step.content.trim().length > 0;

      if (hasTools) {
        result.totalToolBatches += 1;
        if (hasVisibleText) {
          result.interleavedUpdates += 1;
          result.currentSilentStreak = 0;
        } else {
          result.currentSilentStreak += 1;
        }
      } else if (hasVisibleText) {
        result.currentSilentStreak = 0;
      }
    }
  }

  return result;
}

export async function listRecentConversations(appData, limit = 30) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
  if (!appData) return [];

  const dbPath = join(appData, 'conversation_summaries.db');
  if (existsSync(dbPath)) {
    let db = null;
    try {
      const { DatabaseSync } = await import('node:sqlite');
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          'SELECT conversation_id, title, preview, step_count, last_modified_time, status, not_fully_idle ' +
            'FROM conversation_summaries WHERE step_count > 0 AND nesting_depth = 0 ORDER BY last_modified_time DESC LIMIT ?',
        )
        .all(safeLimit);

      if (Array.isArray(rows) && rows.length > 0) {
        return rows.map((row) => ({
          conversationId: row.conversation_id,
          title: row.title || oneLine(row.preview || '', 48) || row.conversation_id.slice(0, 8),
          stepCount: Number(row.step_count || 0),
          lastModifiedTime: row.last_modified_time || '',
          status: row.status || '',
          notFullyIdle: Boolean(row.not_fully_idle),
        }));
      }
    } catch {
      // Fallback below.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close error.
      }
    }
  }

  const brainDir = join(appData, 'brain');
  const entries = [];
  for (const dirName of safeReaddir(brainDir)) {
    if (!ID_RE.test(dirName)) continue;
    const tPath = join(brainDir, dirName, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const s = statSync(tPath);
      entries.push({
        conversationId: dirName,
        title: `Session ${dirName.slice(0, 8)}`,
        stepCount: 0,
        lastModifiedTime: new Date(s.mtimeMs).toISOString(),
        status: '',
        notFullyIdle: false,
        _mtime: s.mtimeMs,
      });
    } catch {
      // Skip dirs without transcript.
    }
  }
  entries.sort((a, b) => b._mtime - a._mtime);
  return entries.slice(0, safeLimit).map(({ _mtime, ...rest }) => rest);
}
