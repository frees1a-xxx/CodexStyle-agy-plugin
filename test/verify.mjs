/**
 * @fileoverview Hermetic 5-suite verification test for `CodexStyle-agy-plugin` (`live-progress`).
 * Works both inside local Antigravity desktop installations and on bare CI runners.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  analyzeCurrentTurnFast,
  analyzeTranscriptProgress,
  getEffectiveStatus,
  MAX_NUDGES_PER_TURN,
  pruneStaleSessions,
  readState,
  updateConfig,
} from '../lib/progress_core.mjs';
import {
  cleanUserPrompt,
  computeCompactDiff,
  readCodexStream,
  unwrapArg,
} from '../lib/codex_stream.mjs';
import { bumpSemver, bumpVersions, checkVersions } from '../scripts/version_manager.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(__dirname);
const PLUGIN_DIR_NAME = basename(PLUGIN_ROOT);
const SIDECAR_LOADER = join(
  process.env.USERPROFILE || process.env.HOME || '',
  '.gemini',
  'config',
  'node_modules',
  'sidecar_sdk',
  'register_loader.js',
);

function createMockSidecarLoader(baseTempDir) {
  const sdkMockPath = join(baseTempDir, 'mock_sidecar_sdk.mjs');
  const hooksPath = join(baseTempDir, 'mock_loader_hooks.mjs');
  const registerPath = join(baseTempDir, 'mock_register_loader.js');

  writeFileSync(
    sdkMockPath,
    `import http from 'node:http';

export class Response {
  constructor(body, opts = {}) {
    this.body = body;
    this.status = opts.status || 200;
    this.contentType = opts.contentType || 'application/json; charset=utf-8';
  }
}

export class SidecarApp {
  constructor() {
    this.routes = new Map();
    this.server = null;
    this.config = {
      conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || '',
    };
  }
  page(path, handler) {
    this.routes.set('GET ' + path, { handler, isPage: true });
  }
  api(path, handler, method = 'GET') {
    this.routes.set(method.toUpperCase() + ' ' + path, { handler, isPage: false });
  }
  run() {
    const token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '';
    const port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
    this.server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const key = (req.method || 'GET').toUpperCase() + ' ' + url.pathname;
        const entry = this.routes.get(key);
        if (!entry) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Not found' }));
          return;
        }
        if (req.method === 'POST' && token) {
          const got = req.headers['x-sidecar-token'];
          if (got !== token) {
            res.statusCode = 401;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
          }
        }
        let data = Object.fromEntries(url.searchParams.entries());
        if (req.method === 'POST') {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const raw = Buffer.concat(chunks).toString('utf-8').trim();
          if (raw) data = JSON.parse(raw);
        }
        const out = await entry.handler(data);
        if (out instanceof Response) {
          res.statusCode = out.status;
          res.setHeader('Content-Type', out.contentType);
          res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
        } else if (typeof out === 'string') {
          res.statusCode = 200;
          res.setHeader('Content-Type', entry.isPage ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8');
          res.end(out);
        } else {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify(out ?? {}));
        }
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    });
    this.server.listen(port, '127.0.0.1', () => {
      const addr = this.server.address();
      console.log('listening on 127.0.0.1:' + addr.port);
    });
  }
  close() {
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    });
  }
}
`,
    'utf-8',
  );

  const sdkUrl = pathToFileURL(sdkMockPath).href;
  writeFileSync(
    hooksPath,
    `export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'sidecar_sdk') {
    return { shortCircuit: true, url: ${JSON.stringify(sdkUrl)} };
  }
  return nextResolve(specifier, context);
}
`,
    'utf-8',
  );

  const hooksUrl = pathToFileURL(hooksPath).href;
  writeFileSync(
    registerPath,
    `import { register } from 'node:module';
register(${JSON.stringify(hooksUrl)});
`,
    'utf-8',
  );

  return registerPath;
}

function testStateAndOverrides() {
  const tempDir = mkdtempSync(join(tmpdir(), 'lp-state-'));
  try {
    const convA = '11111111-1111-4111-8111-111111111111';
    const convB = '22222222-2222-4222-8222-222222222222';

    const init = readState(tempDir);
    assert.equal(init.globalMode, 'standard');
    assert.equal(init.silentThreshold, 5);

    updateConfig(tempDir, { globalMode: 'detailed', silentThreshold: 99 });
    let sA = getEffectiveStatus(readState(tempDir), convA);
    assert.equal(sA.globalMode, 'detailed');
    assert.equal(sA.silentThreshold, 10);
    assert.equal(sA.effectiveMode, 'detailed');
    assert.equal(sA.thresholdForSession, 2, 'detailed mode caps thresholdForSession at min(2, silentThreshold)');

    updateConfig(tempDir, { silentThreshold: 1 });
    assert.equal(readState(tempDir).silentThreshold, 2);

    updateConfig(tempDir, { convId: convA, sessionMode: 'off' });
    sA = getEffectiveStatus(readState(tempDir), convA);
    const sB = getEffectiveStatus(readState(tempDir), convB);
    assert.equal(sA.sessionOverride, 'off');
    assert.equal(sA.effectiveMode, 'off');
    assert.equal(sB.sessionOverride, 'inherit');
    assert.equal(sB.effectiveMode, 'detailed');

    updateConfig(tempDir, { convId: convA, sessionMode: 'inherit' });
    assert.equal(getEffectiveStatus(readState(tempDir), convA).effectiveMode, 'detailed');

    console.log('[PASS] 1. State management, per-session overrides & threshold clamping verified');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function testTranscriptAnalysisAndHook() {
  const tempDir = mkdtempSync(join(tmpdir(), 'lp-hook-'));
  try {
    const storeDir = join(tempDir, 'store');
    const appData = join(tempDir, 'app');
    const convId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });

    const writeSteps = (steps) => {
      writeFileSync(
        join(logsDir, 'transcript.jsonl'),
        steps.map((s) => JSON.stringify(s)).join('\n'),
        'utf-8',
      );
    };

    const baseSteps = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Run checks' },
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Checking config.', tool_calls: [{ name: 'read_file' }] },
      { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] },
      { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] },
    ];
    writeSteps(baseSteps);

    let tel = analyzeTranscriptProgress(appData, convId);
    assert.equal(tel.totalTurns, 1);
    assert.equal(tel.totalToolBatches, 3);
    assert.equal(tel.interleavedUpdates, 1);
    assert.equal(tel.currentSilentStreak, 2);
    assert.equal(tel.newestStepIndex, 3);

    const runHook = () => {
      const out = execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'progress_hook.mjs')], {
        cwd: PLUGIN_ROOT,
        input: JSON.stringify({
          conversationId: convId,
          transcriptPath: join(logsDir, 'transcript.jsonl'),
          hookEventName: 'PreInvocation',
        }),
        encoding: 'utf-8',
        env: { ...process.env, LIVE_PROGRESS_STORE_DIR: storeDir },
      });
      return JSON.parse(out.trim() || '{}');
    };

    assert.deepEqual(runHook(), {}, 'Below threshold in default mode should output {}');

    writeSteps([
      ...baseSteps,
      { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] },
      { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] },
      { step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] },
    ]);
    const nudgeOut = runHook();
    assert.ok(
      nudgeOut.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[live-progress nudge]'),
      'Silent streak >= threshold should inject nudge',
    );

    assert.deepEqual(runHook(), {}, 'Cooldown should prevent back-to-back nudges');

    writeSteps([
      ...baseSteps,
      { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] },
      { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] },
      { step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Found the issue; editing now.', tool_calls: [{ name: 'edit_file' }] },
    ]);
    tel = analyzeTranscriptProgress(appData, convId);
    assert.equal(tel.interleavedUpdates, 2);
    assert.equal(tel.currentSilentStreak, 0);

    updateConfig(storeDir, { convId, sessionMode: 'off' });
    const offOut = runHook();
    assert.ok(
      offOut.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[live-progress: mode=off]'),
      'Changing session to off should inject mode=off directive once',
    );
    assert.deepEqual(runHook(), {}, 'Second hook run after mode=off must return {}');

    console.log('[PASS] 2. Transcript silent-streak telemetry & PreInvocation hook nudge/cooldown/off verified');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function testSidecarAndCli() {
  const tempDir = mkdtempSync(join(tmpdir(), 'lp-sidecar-'));
  const tempStoreDir = join(tempDir, 'store');
  const tempAppData = join(tempDir, 'appData');
  const testConvId = 'cccccccc-dddd-4eee-8fff-111111111111';
  const logsDir = join(tempAppData, 'brain', testConvId, '.system_generated', 'logs');
  mkdirSync(logsDir, { recursive: true });
  writeFileSync(
    join(logsDir, 'transcript.jsonl'),
    [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Inspect repo' },
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Scanning files.', tool_calls: [{ name: 'read_file' }] },
    ]
      .map((s) => JSON.stringify(s))
      .join('\n'),
    'utf-8',
  );

  const token = 'lp-test-token-456';
  const sidecarMain = join(PLUGIN_ROOT, 'sidecars', 'control_panel', 'main.mjs');
  const loaderPath = existsSync(SIDECAR_LOADER) ? SIDECAR_LOADER : createMockSidecarLoader(tempDir);
  const childEnv = {
    ...process.env,
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5387',
    ANTIGRAVITY_CSRF_TOKEN: 'dummy-csrf',
    ANTIGRAVITY_SIDECAR_WEB_PORT: '0',
    ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
    ANTIGRAVITY_CONVERSATION_ID: testConvId,
    ANTIGRAVITY_EXECUTABLE_DATA_DIR: join(tempAppData, 'sidecar_data', 'control_panel'),
    LIVE_PROGRESS_STORE_DIR: tempStoreDir,
  };

  const child = spawn(process.execPath, ['--import', pathToFileURL(loaderPath).href, sidecarMain], {
    cwd: join(PLUGIN_ROOT, 'sidecars', 'control_panel'),
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const port = await new Promise((resolve, reject) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      const timer = setTimeout(() => {
        reject(new Error(`Sidecar startup timed out. stdout=${stdoutBuf} stderr=${stderrBuf}`));
      }, 10_000);

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf-8');
        const m = /listening on 127\.0\.0\.1:(\d+)/.exec(stdoutBuf);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf-8');
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Sidecar exited prematurely (${code}). stderr=${stderrBuf}`));
      });
    });

    const baseUrl = `http://127.0.0.1:${port}`;

    const indexRes = await fetch(`${baseUrl}/`);
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.ok(html.includes('Live Progress'));

    const stateRes = await fetch(`${baseUrl}/api/state?conversationId=${testConvId}`);
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.status.effectiveMode, 'standard');
    assert.equal(stateJson.telemetry.totalTurns, 1);

    // Check /api/stream & ETag short-circuit
    const streamRes = await fetch(`${baseUrl}/api/stream?conversationId=${testConvId}`);
    assert.equal(streamRes.status, 200);
    const streamJson = await streamRes.json();
    assert.equal(streamJson.stream.exists, true);
    assert.equal(streamJson.stream.turns.length, 1);
    assert.ok(streamJson.etag);

    const cachedStreamRes = await fetch(
      `${baseUrl}/api/stream?conversationId=${testConvId}&etag=${encodeURIComponent(streamJson.etag)}`,
    );
    assert.equal(cachedStreamRes.status, 200);
    const cachedStreamJson = await cachedStreamRes.json();
    assert.equal(cachedStreamJson.unchanged, true);

    const unauthPost = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: testConvId, sessionMode: 'off' }),
    });
    assert.equal(unauthPost.status, 401, 'Unauthenticated POST /api/config must return 401');

    const authPost = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': token,
      },
      body: JSON.stringify({
        conversationId: testConvId,
        sessionMode: 'detailed',
        silentThreshold: 3,
      }),
    });
    assert.equal(authPost.status, 200);
    const authJson = await authPost.json();
    assert.equal(authJson.ok, true);
    assert.equal(authJson.status.effectiveMode, 'detailed');
    assert.equal(authJson.status.silentThreshold, 3);

    // CLI status & set checks including dynamic directory links & version
    const expectedVersion = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf-8')).version;
    const cliPath = join(PLUGIN_ROOT, 'scripts', 'progress_cli.mjs');
    const cliStatus = JSON.parse(
      execFileSync(
        process.execPath,
        [cliPath, 'status', '--conv', testConvId, '--store-dir', tempStoreDir],
        { encoding: 'utf-8', env: childEnv },
      ),
    );
    assert.equal(cliStatus.effectiveMode, 'detailed');
    assert.equal(cliStatus.version, expectedVersion);
    assert.equal(cliStatus.pluginDir, PLUGIN_DIR_NAME);
    assert.equal(cliStatus.links.customization, `customization://${PLUGIN_DIR_NAME}`);
    assert.equal(cliStatus.links.sidecar, `sidecar://${PLUGIN_DIR_NAME}/control_panel/`);

    const cliSet = JSON.parse(
      execFileSync(
        process.execPath,
        [cliPath, 'set', '--conv', testConvId, '--session', 'off', '--store-dir', tempStoreDir],
        { encoding: 'utf-8', env: childEnv },
      ),
    );
    assert.equal(cliSet.effectiveMode, 'off');

    console.log(`[PASS] 3. Sidecar HTTP server on 127.0.0.1:${port} & CLI status/set/links verified`);
  } finally {
    child.kill('SIGTERM');
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function testFastTailCapAndPrune() {
  const tempDir = mkdtempSync(join(tmpdir(), 'lp-v11-'));
  try {
    const storeDir = join(tempDir, 'store');
    const appData = join(tempDir, 'app');
    const convId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const transcriptPath = join(logsDir, 'transcript.jsonl');

    const bigPad = 'x'.repeat(3400);
    const lines = [];
    for (let i = 0; i < 100; i++) {
      lines.push(
        JSON.stringify({
          step_index: i,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: `Old step ${i}: ${bigPad}`,
          tool_calls: [],
        }),
      );
    }
    const turn1Anchor = 100;
    lines.push(JSON.stringify({ step_index: turn1Anchor, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Turn 1' }));
    for (let s = 1; s <= 5; s++) {
      lines.push(JSON.stringify({ step_index: turn1Anchor + s, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] }));
    }
    writeFileSync(transcriptPath, lines.join('\n'), 'utf-8');

    const fast = analyzeCurrentTurnFast(appData, convId, transcriptPath);
    assert.equal(fast.exists, true);
    assert.equal(fast.turnAnchorStepIndex, turn1Anchor);
    assert.equal(fast.currentSilentStreak, 5);
    assert.equal(fast.newestStepIndex, turn1Anchor + 5);

    const runHook = () => {
      const out = execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'progress_hook.mjs')], {
        cwd: PLUGIN_ROOT,
        input: JSON.stringify({
          conversationId: convId,
          transcriptPath,
          hookEventName: 'PreInvocation',
        }),
        encoding: 'utf-8',
        env: { ...process.env, LIVE_PROGRESS_STORE_DIR: storeDir },
      });
      return JSON.parse(out.trim() || '{}');
    };

    assert.equal(MAX_NUDGES_PER_TURN, 2);
    const nudge1 = runHook();
    assert.ok(nudge1.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[live-progress nudge]'));

    for (let s = 6; s <= 10; s++) {
      lines.push(JSON.stringify({ step_index: turn1Anchor + s, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] }));
    }
    writeFileSync(transcriptPath, lines.join('\n'), 'utf-8');
    const nudge2 = runHook();
    assert.ok(nudge2.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[live-progress nudge]'));

    for (let s = 11; s <= 16; s++) {
      lines.push(JSON.stringify({ step_index: turn1Anchor + s, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] }));
    }
    writeFileSync(transcriptPath, lines.join('\n'), 'utf-8');
    assert.deepEqual(runHook(), {}, 'Must stop nudging after MAX_NUDGES_PER_TURN (2) in one turn');

    const turn2Anchor = 117;
    lines.push(JSON.stringify({ step_index: turn2Anchor, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Turn 2' }));
    for (let s = 1; s <= 5; s++) {
      lines.push(JSON.stringify({ step_index: turn2Anchor + s, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command' }] }));
    }
    writeFileSync(transcriptPath, lines.join('\n'), 'utf-8');
    const turn2Nudge = runHook();
    assert.ok(
      turn2Nudge.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[live-progress nudge]'),
      'New USER_INPUT turn should reset nudgesInTurn counter',
    );

    const now = Date.parse('2026-11-27T00:00:00Z');
    const oldDate = '2026-09-01T00:00:00Z';
    const freshDate = '2026-11-26T00:00:00Z';
    const mockState = {
      version: 1,
      globalMode: 'standard',
      silentThreshold: 4,
      sessions: {
        expiredInherit: { mode: 'inherit', updatedAt: oldDate },
        freshInherit: { mode: 'inherit', updatedAt: freshDate },
        oldExplicitOff: { mode: 'off', updatedAt: oldDate },
      },
    };
    pruneStaleSessions(mockState, now);
    assert.equal(mockState.sessions.expiredInherit, undefined, 'Expired inherit entry must be pruned');
    assert.ok(mockState.sessions.freshInherit, 'Fresh inherit entry must be retained');
    assert.ok(mockState.sessions.oldExplicitOff, 'Explicit override must be retained');

    console.log('[PASS] 4. O(1) tail reader (>300KB), MAX_NUDGES_PER_TURN cap & pruneStaleSessions verified');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function testVersionManagerAndManifest() {
  const checked = checkVersions(PLUGIN_ROOT);
  assert.equal(checked.ok, true);
  assert.equal(checked.pluginName, 'live-progress');

  const tempDir = mkdtempSync(join(tmpdir(), 'lp-ver-'));
  try {
    mkdirSync(join(tempDir, 'rules'), { recursive: true });
    mkdirSync(join(tempDir, 'sidecars', 'control_panel'), { recursive: true });
    for (const rel of [
      'plugin.json',
      'package.json',
      'hooks.json',
      'CHANGELOG.md',
      join('rules', 'AGENTS.md'),
      join('sidecars', 'control_panel', 'package.json'),
      join('sidecars', 'control_panel', 'sidecar.json'),
    ]) {
      cpSync(join(PLUGIN_ROOT, rel), join(tempDir, rel));
    }

    const expectedNext = bumpSemver(checked.version, 'minor');
    const bumpRes = bumpVersions('minor', tempDir, { date: '2026-12-01' });
    assert.equal(bumpRes.ok, true);
    assert.equal(bumpRes.version, expectedNext);

    const tagCheck = checkVersions(tempDir, { expectTag: `v${expectedNext}` });
    assert.equal(tagCheck.ok, true);
    assert.equal(tagCheck.version, expectedNext);

    const changelog = readFileSync(join(tempDir, 'CHANGELOG.md'), 'utf-8');
    assert.ok(changelog.includes(`## [${expectedNext}] - 2026-12-01`));

    console.log(`[PASS] 5. Manifest compliance & version manager (${checked.version} -> ${expectedNext}) verified`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function testCodexStreamAndDiff() {
  assert.equal(unwrapArg('"npm test"'), 'npm test');
  assert.deepEqual(unwrapArg('[{"title":"Build","status":"done"}]'), [{ title: 'Build', status: 'done' }]);
  assert.equal(
    cleanUserPrompt('<USER_REQUEST>\nFix bug\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>'),
    'Fix bug',
  );

  const diff = computeCompactDiff('line1\nconst a = 1;\nline3', 'line1\nconst a = 2;\nconst b = 3;\nline3');
  assert.equal(diff.removed, 1);
  assert.equal(diff.added, 2);
  assert.ok(diff.lines.some((l) => l.type === 'del' && l.text === 'const a = 1;'));
  assert.ok(diff.lines.some((l) => l.type === 'add' && l.text === 'const b = 3;'));

  const tempDir = mkdtempSync(join(tmpdir(), 'lp-stream-'));
  try {
    const convId = 'dddddddd-eeee-4fff-8aaa-222222222222';
    const logsDir = join(tempDir, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const fullPath = join(logsDir, 'transcript_full.jsonl');

    const steps = [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-11-27T09:00:00Z',
        content: '<USER_REQUEST>\nUpgrade widget\n</USER_REQUEST>',
      },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-27T09:00:02Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 120,
        thinking: 'Inspecting core config first.',
        content: 'Updating config and running verification.',
        tool_calls: [
          { name: 'update_focus', args: { focus: '"Editing widget"' } },
          { name: 'update_steps', args: { steps: [{ title: 'Edit config', status: 'done' }] } },
          { name: 'edit_file', args: { Path: JSON.stringify('d:\\proj\\cfg.js'), Target: '"const x = 1;"', Replacement: '"const x = 2;"' } },
          { name: 'run_command', args: { CommandLine: '"npm test"', toolSummary: '"Run tests"' } },
        ],
      },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        created_at: '2026-11-27T09:00:04Z',
        content: 'Created At: 2026-11-27\nCommand exited with code 0.\n\nCommand output:\nALL PASSED',
      },
    ];
    writeFileSync(fullPath, steps.map((s) => JSON.stringify(s)).join('\n'), 'utf-8');

    const stream = readCodexStream(tempDir, convId);
    assert.equal(stream.exists, true);
    assert.equal(stream.latestFocus, 'Editing widget');
    assert.equal(stream.latestSteps?.length, 1);
    assert.equal(stream.tokenStats?.contextTokens, 10000);
    assert.equal(stream.tokenStats?.cacheHitRate, 90);
    assert.equal(stream.turns.length, 1);

    const items = stream.turns[0].items;
    assert.ok(items.some((it) => it.kind === 'thought' && it.durationSec === 2));
    assert.ok(items.some((it) => it.kind === 'diff' && it.added === 1 && it.removed === 1 && it.fileName === 'cfg.js'));
    assert.ok(items.some((it) => it.kind === 'command' && it.commandLine === 'npm test' && it.exitCode === 0 && it.output.includes('ALL PASSED')));

    console.log('[PASS] 6. Codex stream parser, diff engine & telemetry verified');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  testStateAndOverrides();
  testTranscriptAnalysisAndHook();
  await testSidecarAndCli();
  testFastTailCapAndPrune();
  testVersionManagerAndManifest();
  testCodexStreamAndDiff();
  console.log('ALL LIVE-PROGRESS CHECKS PASSED.');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
