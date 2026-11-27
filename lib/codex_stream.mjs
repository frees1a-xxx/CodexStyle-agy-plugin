/**
 * @fileoverview Bounded tail parser and unified diff builder for Codex Studio (`live-progress` v2.0.0).
 *
 * Reads `transcript_full.jsonl` (falling back to `transcript.jsonl`) in O(1) bounded tail chunks
 * to construct Codex App-style compact turns, $ command cards, red/green file diffs, thought chips,
 * pinned checklists, and real prompt-cache/context telemetry.
 */

import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { ID_RE, oneLine } from './progress_core.mjs';

function fileBaseName(filePath) {
  const parts = String(filePath ?? '').replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

const DEFAULT_TAIL_BYTES = 786432; // 768 KB
const DEFAULT_MAX_TURNS = 12;

function safeJsonParse(text, fallback = null) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Unwraps stringified JSON tool arguments produced by transcript serialization
 * (e.g. `"\"npm test\""` -> `"npm test"`).
 */
export function unwrapArg(val) {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return val;
    }
  }
  return val;
}

/**
 * Extracts clean user message text from `<USER_REQUEST>` wrappers and strips system noise.
 */
export function cleanUserPrompt(raw) {
  const text = String(raw ?? '');
  const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (reqMatch) {
    return reqMatch[1].trim();
  }
  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .trim();
}

/**
 * Computes a compact unified diff between `oldText` and `newText` with bounded context lines.
 */
export function computeCompactDiff(oldText = '', newText = '', maxLines = 80) {
  const oldLines = String(oldText ?? '').replace(/\r\n/g, '\n').split('\n');
  const newLines = String(newText ?? '').replace(/\r\n/g, '\n').split('\n');

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const midOld = oldLines.slice(prefix, oldEnd + 1);
  const midNew = newLines.slice(prefix, newEnd + 1);

  const ops = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: oldLines[i] });
  }

  const m = midOld.length;
  const n = midNew.length;

  if (m === 0 && n === 0) {
    // Identical strings
  } else if (m === 0) {
    for (let j = 0; j < n; j++) {
      ops.push({ type: 'add', newLine: prefix + j + 1, text: midNew[j] });
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i++) {
      ops.push({ type: 'del', oldLine: prefix + i + 1, text: midOld[i] });
    }
  } else if (m * n <= 40000) {
    const dp = new Int32Array((m + 1) * (n + 1));
    const width = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * width + j];
          const right = dp[i * width + (j + 1)];
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'ctx', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: midOld[i] });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        ops.push({ type: 'del', oldLine: prefix + i + 1, text: midOld[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', newLine: prefix + j + 1, text: midNew[j] });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ type: 'del', oldLine: prefix + i + 1, text: midOld[i] });
      i += 1;
    }
    while (j < n) {
      ops.push({ type: 'add', newLine: prefix + j + 1, text: midNew[j] });
      j += 1;
    }
  } else {
    for (let i = 0; i < m; i++) {
      ops.push({ type: 'del', oldLine: prefix + i + 1, text: midOld[i] });
    }
    for (let j = 0; j < n; j++) {
      ops.push({ type: 'add', newLine: prefix + j + 1, text: midNew[j] });
    }
  }

  for (let k = oldEnd + 1; k < oldLines.length; k++) {
    const newLineNum = k - oldEnd + newEnd;
    ops.push({ type: 'ctx', oldLine: k + 1, newLine: newLineNum, text: oldLines[k] });
  }

  let added = 0;
  let removed = 0;
  const keep = new Uint8Array(ops.length);
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type === 'add') {
      added += 1;
      for (let c = Math.max(0, idx - 2); c <= Math.min(ops.length - 1, idx + 2); c++) keep[c] = 1;
    } else if (ops[idx].type === 'del') {
      removed += 1;
      for (let c = Math.max(0, idx - 2); c <= Math.min(ops.length - 1, idx + 2); c++) keep[c] = 1;
    }
  }

  const filtered = [];
  for (let idx = 0; idx < ops.length; idx++) {
    if (keep[idx]) {
      filtered.push(ops[idx]);
    }
  }

  const limit = Math.max(4, Number(maxLines) || 80);
  const truncated = filtered.length > limit;
  return {
    added,
    removed,
    lines: truncated ? filtered.slice(0, limit) : filtered,
    truncated,
  };
}

/**
 * Extracts shell exit code, running indicator, and concise output preview from `MODEL:GENERIC` content.
 */
export function parseGenericToolOutput(rawGenericContent = '') {
  const raw = String(rawGenericContent ?? '');
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const cleanedLines = [];

  for (const line of lines) {
    if (/^(Created At|Completed At|Task logs are available at|Showing lines|YOU MUST TAKE|DO NOTHING ELSE\.)\b/.test(line.trim())) {
      continue;
    }
    cleanedLines.push(line);
  }

  const cleaned = cleanedLines.join('\n').trim();
  const exitMatch = /Command exited with code (\d+)/.exec(raw);
  const isRunning = /Tool is running as a background task/i.test(raw);
  const hasError = /Encountered error|ERROR:/i.test(raw);

  let exitCode = null;
  if (exitMatch) {
    exitCode = Number(exitMatch[1]);
  } else if (hasError && !isRunning) {
    exitCode = 1;
  }

  let outputPreview = '';
  const cmdOutMarker = /Command output:\s*\n([\s\S]*)$/.exec(cleaned);
  if (cmdOutMarker) {
    outputPreview = cmdOutMarker[1].trim();
  } else if (!isRunning) {
    outputPreview = cleaned.replace(/^Command exited with code \d+\.?\s*/m, '').trim();
  }

  if (outputPreview.length > 3200) {
    outputPreview = `${outputPreview.slice(0, 3200)}\n…(truncated)`;
  }

  return {
    exitCode,
    isRunning,
    hasError,
    outputPreview,
  };
}

function readTailLines(targetPath, tailBytes = DEFAULT_TAIL_BYTES) {
  let fd = null;
  try {
    fd = openSync(targetPath, 'r');
    const stat = fstatSync(fd);
    if (stat.size === 0) return [];
    const readLen = Math.min(stat.size, Math.max(4096, Number(tailBytes) || DEFAULT_TAIL_BYTES));
    const startOffset = stat.size - readLen;
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const bytes = readSync(fd, buf, totalRead, readLen - totalRead, startOffset + totalRead);
      if (bytes <= 0) break;
      totalRead += bytes;
    }
    let chunk = buf.subarray(0, totalRead).toString('utf-8');
    if (startOffset > 0) {
      const firstNl = chunk.indexOf('\n');
      chunk = firstNl >= 0 ? chunk.slice(firstNl + 1) : '';
    }
    const steps = [];
    for (const line of chunk.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const obj = safeJsonParse(t, null);
      if (obj && typeof obj === 'object') {
        steps.push(obj);
      }
    }
    return steps;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function formatToolPill(tc) {
  const name = String(tc?.name || 'tool');
  const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};

  if (name === 'read_file') {
    const p = unwrapArg(args.Path || args.path || '');
    const fn = p ? fileBaseName(p) : 'file';
    const start = unwrapArg(args.StartLine);
    const end = unwrapArg(args.EndLine);
    const range = start && end ? ` · L${start}-${end}` : '';
    return { toolName: name, label: `Read ${fn}${range}`, filePath: String(p || '') };
  }
  if (name === 'search_web') {
    const q = oneLine(String(unwrapArg(args.query || '')), 42);
    return { toolName: name, label: `Web "${q}"` };
  }
  if (name === 'invoke_subagent') {
    const role = oneLine(String(unwrapArg(args.Role || args.TypeName || 'subagent')), 32);
    return { toolName: name, label: `Subagent · ${role}` };
  }
  if (name === 'list_resources' || name === 'read_resource') {
    return { toolName: name, label: `MCP ${oneLine(String(unwrapArg(args.ServerName || '')), 24)}` };
  }
  if (name === 'schedule') {
    const sec = unwrapArg(args.DurationSeconds);
    return { toolName: name, label: sec ? `Timer ${sec}s` : 'Schedule' };
  }
  if (name === 'ask_question') {
    return { toolName: name, label: 'Ask User' };
  }
  if (name === 'exit_plan_mode' || name === 'enter_plan_mode') {
    return { toolName: name, label: name === 'exit_plan_mode' ? 'Plan Ready' : 'Enter Plan' };
  }
  return { toolName: name, label: name };
}

/**
 * Resolves and reads a bounded Codex App-style stream of turns, commands, diffs, and telemetry.
 */
export function readCodexStream(appData, convId, options = {}) {
  const empty = {
    exists: false,
    convId: convId || null,
    isTurnRunning: false,
    tokenStats: null,
    latestSteps: null,
    latestFocus: '',
    turns: [],
  };

  let targetPath = '';
  if (options.explicitTranscriptPath && existsSync(options.explicitTranscriptPath)) {
    targetPath = options.explicitTranscriptPath;
  } else if (appData && convId && ID_RE.test(convId)) {
    const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
    const fullPath = join(logsDir, 'transcript_full.jsonl');
    const compactPath = join(logsDir, 'transcript.jsonl');
    if (existsSync(fullPath)) {
      targetPath = fullPath;
    } else if (existsSync(compactPath)) {
      targetPath = compactPath;
    }
  }

  if (!targetPath) return empty;
  const steps = readTailLines(targetPath, options.tailBytes || DEFAULT_TAIL_BYTES);
  if (!steps) return empty;

  const result = {
    exists: true,
    convId: convId || null,
    isTurnRunning: false,
    tokenStats: null,
    latestSteps: null,
    latestFocus: '',
    turns: [],
  };

  if (steps.length === 0) return result;

  const turns = [];
  let currentTurn = null;
  let turnCounter = 0;
  let prevTimestampMs = null;

  const ensureTurn = (step) => {
    if (!currentTurn) {
      turnCounter += 1;
      currentTurn = {
        turnIndex: turnCounter,
        stepIndex: Number.isFinite(step?.step_index) ? step.step_index : 0,
        createdAt: step?.created_at || '',
        userPrompt: '',
        items: [],
        latestSteps: null,
        latestFocus: '',
      };
      turns.push(currentTurn);
    }
    return currentTurn;
  };

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepMs = step.created_at ? Date.parse(step.created_at) : NaN;
    const durationSec =
      Number.isFinite(stepMs) && Number.isFinite(prevTimestampMs) && stepMs >= prevTimestampMs
        ? Math.round(((stepMs - prevTimestampMs) / 1000) * 10) / 10
        : null;
    if (Number.isFinite(stepMs)) {
      prevTimestampMs = stepMs;
    }

    if (step.source === 'USER_EXPLICIT' && step.type === 'USER_INPUT') {
      turnCounter += 1;
      currentTurn = {
        turnIndex: turnCounter,
        stepIndex: Number.isFinite(step.step_index) ? step.step_index : i,
        createdAt: step.created_at || '',
        userPrompt: cleanUserPrompt(step.content),
        items: [],
        latestSteps: null,
        latestFocus: '',
      };
      turns.push(currentTurn);
      continue;
    }

    if (step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE') {
      const turn = ensureTurn(step);
      const stepIdx = Number.isFinite(step.step_index) ? step.step_index : i;

      const inputTokens = Number(step.input_tokens || 0);
      const cacheReadTokens = Number(step.cache_read_tokens || 0);
      const outputTokens = Number(step.output_tokens || 0);
      const contextTokens = inputTokens + cacheReadTokens;
      const cacheHitRate =
        contextTokens > 0 ? Math.round((cacheReadTokens / contextTokens) * 1000) / 10 : null;

      result.tokenStats = {
        model: step.model || result.tokenStats?.model || '',
        inputTokens,
        cacheReadTokens,
        outputTokens,
        contextTokens,
        cacheHitRate,
        lastResponseAt: step.created_at || result.tokenStats?.lastResponseAt || '',
      };

      const rawThinking = typeof step.thinking === 'string'
        ? step.thinking
        : (typeof step.thought === 'string' ? step.thought : '');
      if (rawThinking.trim()) {
        turn.items.push({
          kind: 'thought',
          stepIndex: stepIdx,
          durationSec,
          preview: oneLine(rawThinking, 140),
          fullText: rawThinking.trim().slice(0, 2400),
        });
      }

      const tools = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      const hasTools = tools.length > 0;
      const contentText = typeof step.content === 'string' ? step.content.trim() : '';
      if (contentText) {
        turn.items.push({
          kind: 'message',
          stepIndex: stepIdx,
          isFinal: !hasTools,
          text: contentText.slice(0, 12000),
          createdAt: step.created_at || '',
        });
      }

      // Check immediately following MODEL:GENERIC for tool execution results
      const nextStep = i + 1 < steps.length ? steps[i + 1] : null;
      const genericMeta =
        nextStep && nextStep.source === 'MODEL' && nextStep.type === 'GENERIC'
          ? parseGenericToolOutput(nextStep.content)
          : null;

      let pillBuffer = [];
      const flushPills = () => {
        if (pillBuffer.length > 0) {
          turn.items.push({
            kind: 'tool_group',
            stepIndex: stepIdx,
            pills: pillBuffer,
          });
          pillBuffer = [];
        }
      };

      for (const tc of tools) {
        const name = String(tc?.name || '');
        const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};

        if (name === 'update_steps') {
          const parsedSteps = unwrapArg(args.steps);
          if (Array.isArray(parsedSteps)) {
            const cleanSteps = parsedSteps
              .filter((s) => s && typeof s === 'object' && s.title)
              .map((s) => ({
                title: String(s.title),
                status: String(s.status || 'pending'),
              }));
            turn.latestSteps = cleanSteps;
            result.latestSteps = cleanSteps;
          }
          continue;
        }

        if (name === 'update_focus') {
          const focus = String(unwrapArg(args.focus) || '').trim();
          if (focus) {
            turn.latestFocus = focus;
            result.latestFocus = focus;
          }
          continue;
        }

        if (name === 'run_command') {
          flushPills();
          const commandLine = String(unwrapArg(args.CommandLine) || '').trim();
          const toolSummary = String(unwrapArg(args.toolSummary) || '').trim();
          turn.items.push({
            kind: 'command',
            stepIndex: stepIdx,
            commandLine: commandLine.slice(0, 2000),
            toolSummary,
            exitCode: genericMeta ? genericMeta.exitCode : null,
            isRunning: genericMeta ? genericMeta.isRunning : false,
            output: genericMeta ? genericMeta.outputPreview : '',
          });
          continue;
        }

        if (name === 'edit_file') {
          flushPills();
          const filePath = String(unwrapArg(args.Path) || '');
          const oldText = String(unwrapArg(args.Target) || '');
          const newText = String(unwrapArg(args.Replacement) || '');
          const diff = computeCompactDiff(oldText, newText, 80);
          turn.items.push({
            kind: 'diff',
            mode: 'M',
            stepIndex: stepIdx,
            filePath,
            fileName: filePath ? fileBaseName(filePath) : 'file',
            added: diff.added,
            removed: diff.removed,
            lines: diff.lines,
            truncated: diff.truncated,
          });
          continue;
        }

        if (name === 'write_file') {
          flushPills();
          const filePath = String(unwrapArg(args.Path) || '');
          const rawContent = String(unwrapArg(args.Content) || '');
          const contentLines = rawContent ? rawContent.replace(/\r\n/g, '\n').split('\n') : [];
          const previewCount = Math.min(contentLines.length, 30);
          const diffLines = contentLines.slice(0, previewCount).map((line, idx) => ({
            type: 'add',
            newLine: idx + 1,
            text: line,
          }));
          turn.items.push({
            kind: 'diff',
            mode: 'A',
            stepIndex: stepIdx,
            filePath,
            fileName: filePath ? fileBaseName(filePath) : 'file',
            added: contentLines.length,
            removed: 0,
            lines: diffLines,
            truncated: contentLines.length > previewCount,
          });
          continue;
        }

        pillBuffer.push(formatToolPill(tc));
      }
      flushPills();
    }
  }

  const lastStep = steps[steps.length - 1];
  const lastHasTools =
    lastStep?.source === 'MODEL' &&
    lastStep?.type === 'PLANNER_RESPONSE' &&
    Array.isArray(lastStep.tool_calls) &&
    lastStep.tool_calls.length > 0;
  result.isTurnRunning =
    Boolean(lastStep) &&
    (lastStep.type !== 'PLANNER_RESPONSE' || lastHasTools);

  const maxTurns = Math.max(1, Number(options.maxTurns) || DEFAULT_MAX_TURNS);
  result.turns = turns.length > maxTurns ? turns.slice(-maxTurns) : turns;
  return result;
}
