#!/usr/bin/env node
/**
 * @fileoverview PreInvocation lifecycle hook for `live-progress` (v1.1.0).
 *
 * Optimizations over v1.0.0:
 * - Exempts internal subagent/worker threads via `isSubagentConversation`.
 * - Uses O(1) 256KB tail reader (`analyzeCurrentTurnFast`) instead of full transcript scan.
 * - Caps nudges per turn (`MAX_NUDGES_PER_TURN = 2`) to prevent trajectory bloat.
 * - Auto-prunes stale session records when persisting `state.json`.
 */

import { join } from 'node:path';
import {
  analyzeCurrentTurnFast,
  getEffectiveStatus,
  getStoreDir,
  ID_RE,
  isSubagentConversation,
  MAX_NUDGES_PER_TURN,
  pruneStaleSessions,
  readState,
  resolveAppData,
  writeJsonAtomic,
} from '../lib/progress_core.mjs';

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    process.stdin.on('error', () => resolve(''));
  });
}

function finish(payload = {}) {
  process.stdout.write(JSON.stringify(payload));
  process.exit(0);
}

function buildModeDirective(mode) {
  if (mode === 'off') {
    return '[live-progress: mode=off] Omit mid-turn progress commentary in this session and run quietly until the final reply.';
  }
  if (mode === 'detailed') {
    return '[live-progress: mode=detailed] Emit a 1-sentence visible status note in the user\'s language alongside tool calls every 1-2 batches (keep batching tools).';
  }
  return '[live-progress: mode=standard] Emit 1-2 sentences of visible progress in the user\'s language alongside tool calls at phase transitions (keep batching tools).';
}

async function main() {
  const rawStdin = await readStdin();
  if (!rawStdin.trim()) return finish({});

  let input;
  try {
    input = JSON.parse(rawStdin);
  } catch {
    return finish({});
  }

  const convId = typeof input?.conversationId === 'string' ? input.conversationId.trim() : '';
  if (!convId || !ID_RE.test(convId)) {
    return finish({});
  }

  const transcriptPath = typeof input?.transcriptPath === 'string' ? input.transcriptPath : '';
  const appData = resolveAppData(convId, { transcriptPath });

  // Do not interfere with background subagents or swarm workers
  if (await isSubagentConversation(appData, convId)) {
    return finish({});
  }

  const storeDir = getStoreDir(appData);
  const state = readState(storeDir);
  const status = getEffectiveStatus(state, convId);
  const telemetry = analyzeCurrentTurnFast(appData, convId, transcriptPath);

  const prevSess = state.sessions[convId] && typeof state.sessions[convId] === 'object'
    ? state.sessions[convId]
    : {};
  const sess = {
    mode: prevSess.mode || 'inherit',
    lastAnnouncedMode: prevSess.lastAnnouncedMode || 'standard',
    lastNudgedStepIndex: Number.isFinite(prevSess.lastNudgedStepIndex) ? prevSess.lastNudgedStepIndex : -999,
    lastNudgeTurnAnchor: Number.isFinite(prevSess.lastNudgeTurnAnchor) ? prevSess.lastNudgeTurnAnchor : -1,
    nudgesInTurn: Number.isFinite(prevSess.nudgesInTurn) ? prevSess.nudgesInTurn : 0,
    updatedAt: prevSess.updatedAt || '',
  };

  if (telemetry.turnAnchorStepIndex !== sess.lastNudgeTurnAnchor) {
    sess.nudgesInTurn = 0;
    sess.lastNudgeTurnAnchor = telemetry.turnAnchorStepIndex;
  }

  if (status.effectiveMode !== sess.lastAnnouncedMode) {
    sess.lastAnnouncedMode = status.effectiveMode;
    sess.updatedAt = new Date().toISOString();
    state.sessions[convId] = sess;
    pruneStaleSessions(state);
    writeJsonAtomic(join(storeDir, 'state.json'), state);

    return finish({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: buildModeDirective(status.effectiveMode),
          },
        },
      ],
    });
  }

  const stepsSinceLastNudge = telemetry.newestStepIndex - sess.lastNudgedStepIndex;
  if (
    status.effectiveMode !== 'off' &&
    sess.nudgesInTurn < MAX_NUDGES_PER_TURN &&
    telemetry.currentSilentStreak >= status.thresholdForSession &&
    stepsSinceLastNudge >= status.thresholdForSession
  ) {
    sess.lastNudgedStepIndex = telemetry.newestStepIndex;
    sess.lastNudgeTurnAnchor = telemetry.turnAnchorStepIndex;
    sess.nudgesInTurn += 1;
    sess.updatedAt = new Date().toISOString();
    state.sessions[convId] = sess;
    pruneStaleSessions(state);
    writeJsonAtomic(join(storeDir, 'state.json'), state);

    return finish({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: `[live-progress nudge] ${telemetry.currentSilentStreak} silent tool rounds; add a 1-2 sentence visible update in the user's language alongside your next tool call or reply.`,
          },
        },
      ],
    });
  }

  return finish({});
}

main().catch(() => finish({}));
