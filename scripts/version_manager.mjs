#!/usr/bin/env node
/**
 * @fileoverview SemVer version manager & Antigravity plugin manifest validator.
 *
 * Usage:
 *   node scripts/version_manager.mjs check [--expect-tag v1.3.0] [--root <dir>]
 *   node scripts/version_manager.mjs bump <patch|minor|major|X.Y.Z> [--date YYYY-MM-DD] [--root <dir>]
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = dirname(__dirname);

export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const PLUGIN_NAME_RE = /^[a-z0-9-]+$/;
export const ALLOWED_PLUGIN_KEYS = new Set([
  'name',
  'displayName',
  'version',
  'description',
  'logo',
  'author',
  'homepage',
  'repository',
  'suggestedPrompts',
  'disabled',
]);

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

function writeJson(filePath, data) {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  const subcommand = args[0] && !args[0].startsWith('-') ? args.shift() : 'check';
  const positionals = [];
  const flags = {};

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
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
  return { subcommand, positionals, flags };
}

function normalizeTagVersion(rawTag) {
  const s = String(rawTag || '').trim();
  if (!s) return '';
  return s.replace(/^refs\/tags\//, '').replace(/^v/, '');
}

export function bumpSemver(current, target) {
  if (SEMVER_RE.test(target)) {
    return target;
  }
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!m) {
    throw new Error(`Current version "${current}" is not valid X.Y.Z SemVer.`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);

  if (target === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (target === 'minor') return `${major}.${minor + 1}.0`;
  if (target === 'major') return `${major + 1}.0.0`;

  throw new Error(`Invalid bump target "${target}". Use patch, minor, major, or X.Y.Z.`);
}

export function checkVersions(rootDir = DEFAULT_ROOT, options = {}) {
  const errors = [];
  const root = resolve(rootDir);

  const pluginJsonPath = join(root, 'plugin.json');
  const rootPkgPath = join(root, 'package.json');
  const sidecarPkgPath = join(root, 'sidecars', 'control_panel', 'package.json');
  const sidecarJsonPath = join(root, 'sidecars', 'control_panel', 'sidecar.json');
  const hooksJsonPath = join(root, 'hooks.json');
  const agentsMdPath = join(root, 'rules', 'AGENTS.md');
  const changelogPath = join(root, 'CHANGELOG.md');

  for (const required of [
    pluginJsonPath,
    rootPkgPath,
    sidecarPkgPath,
    sidecarJsonPath,
    hooksJsonPath,
    agentsMdPath,
    changelogPath,
  ]) {
    if (!existsSync(required)) {
      errors.push(`Missing required file: ${required}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }

  const pluginJson = readJson(pluginJsonPath);
  const rootPkg = readJson(rootPkgPath);
  const sidecarPkg = readJson(sidecarPkgPath);
  const sidecarJson = readJson(sidecarJsonPath);
  const changelog = readFileSync(changelogPath, 'utf-8');
  const agentsMd = readFileSync(agentsMdPath, 'utf-8');

  for (const key of Object.keys(pluginJson)) {
    if (!ALLOWED_PLUGIN_KEYS.has(key)) {
      errors.push(`plugin.json contains unsupported top-level key "${key}" (allowed: ${[...ALLOWED_PLUGIN_KEYS].join(', ')})`);
    }
  }

  if (typeof pluginJson.name !== 'string' || !PLUGIN_NAME_RE.test(pluginJson.name)) {
    errors.push(`plugin.json.name "${pluginJson.name}" must match ${PLUGIN_NAME_RE}`);
  }

  const expectedVersion = String(pluginJson.version || '').trim();
  if (!SEMVER_RE.test(expectedVersion)) {
    errors.push(`plugin.json.version "${expectedVersion}" is not valid SemVer.`);
  }

  if (rootPkg.version !== expectedVersion) {
    errors.push(`package.json.version (${rootPkg.version}) != plugin.json.version (${expectedVersion})`);
  }

  if (sidecarPkg.version !== expectedVersion) {
    errors.push(`sidecars/control_panel/package.json.version (${sidecarPkg.version}) != plugin.json.version (${expectedVersion})`);
  }

  const desc = String(sidecarJson.description || '');
  if (!desc.includes(`(v${expectedVersion})`)) {
    errors.push(`sidecars/control_panel/sidecar.json.description must include "(v${expectedVersion})", got: ${desc}`);
  }

  const escapedVersion = expectedVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const changelogSectionRe = new RegExp(`^##\\s+\\[${escapedVersion}\\]`, 'm');
  if (!changelogSectionRe.test(changelog)) {
    errors.push(`CHANGELOG.md is missing a "## [${expectedVersion}]" section header.`);
  }

  const firstLine = agentsMd.split(/\r?\n/, 1)[0]?.trim();
  if (firstLine === '---') {
    errors.push('rules/AGENTS.md must be plain Markdown without YAML frontmatter.');
  }

  if (options.expectTag) {
    const tagVersion = normalizeTagVersion(options.expectTag);
    if (tagVersion !== expectedVersion) {
      errors.push(`Git tag "${options.expectTag}" (${tagVersion}) != plugin.json.version (${expectedVersion})`);
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }

  return {
    ok: true,
    version: expectedVersion,
    pluginName: pluginJson.name,
  };
}

function upsertChangelogSection(changelogText, nextVersion, dateStr) {
  const escaped = nextVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^##\\s+\\[${escaped}\\]`, 'm').test(changelogText)) {
    return changelogText;
  }

  const newSection = `## [${nextVersion}] - ${dateStr}\n\n### Changed\n- Version bump to v${nextVersion}.\n\n`;
  const firstHeadingIdx = changelogText.search(/^##\s+\[/m);
  if (firstHeadingIdx >= 0) {
    return `${changelogText.slice(0, firstHeadingIdx)}${newSection}${changelogText.slice(firstHeadingIdx)}`;
  }
  return `${changelogText.trimEnd()}\n\n${newSection}`;
}

export function bumpVersions(target, rootDir = DEFAULT_ROOT, options = {}) {
  const root = resolve(rootDir);
  const pluginJsonPath = join(root, 'plugin.json');
  const rootPkgPath = join(root, 'package.json');
  const sidecarPkgPath = join(root, 'sidecars', 'control_panel', 'package.json');
  const sidecarJsonPath = join(root, 'sidecars', 'control_panel', 'sidecar.json');
  const changelogPath = join(root, 'CHANGELOG.md');

  const pluginJson = readJson(pluginJsonPath);
  const rootPkg = readJson(rootPkgPath);
  const sidecarPkg = readJson(sidecarPkgPath);
  const sidecarJson = readJson(sidecarJsonPath);
  const changelog = readFileSync(changelogPath, 'utf-8');

  const currentVersion = String(pluginJson.version || '0.0.0').trim();
  const nextVersion = bumpSemver(currentVersion, target);
  const dateStr = options.date || new Date().toISOString().slice(0, 10);

  pluginJson.version = nextVersion;
  rootPkg.version = nextVersion;
  sidecarPkg.version = nextVersion;

  const baseDesc = String(sidecarJson.description || 'Toggle Codex/Claude-style live intermediate progress updates.');
  if (/\(v[^)]+\)/.test(baseDesc)) {
    sidecarJson.description = baseDesc.replace(/\(v[^)]+\)/, `(v${nextVersion})`);
  } else {
    sidecarJson.description = `${baseDesc.replace(/\.$/, '')} (v${nextVersion}).`;
  }

  writeJson(pluginJsonPath, pluginJson);
  writeJson(rootPkgPath, rootPkg);
  writeJson(sidecarPkgPath, sidecarPkg);
  writeJson(sidecarJsonPath, sidecarJson);
  writeFileSync(changelogPath, upsertChangelogSection(changelog, nextVersion, dateStr), 'utf-8');

  checkVersions(root);

  return {
    ok: true,
    previousVersion: currentVersion,
    version: nextVersion,
    nextCommands: [
      'npm test',
      `git add -A && git commit -m "chore(release): v${nextVersion}"`,
      `git tag -a v${nextVersion} -m "Release v${nextVersion}"`,
      'git push origin main --follow-tags',
    ],
  };
}

function main() {
  const { subcommand, positionals, flags } = parseCliArgs(process.argv);
  const rootDir = typeof flags.root === 'string' ? flags.root : DEFAULT_ROOT;

  if (subcommand === 'check') {
    const res = checkVersions(rootDir, {
      expectTag: typeof flags['expect-tag'] === 'string' ? flags['expect-tag'] : '',
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (subcommand === 'bump') {
    const target = positionals[0];
    if (!target) {
      throw new Error('Usage: node scripts/version_manager.mjs bump <patch|minor|major|X.Y.Z> [--date YYYY-MM-DD]');
    }
    const res = bumpVersions(target, rootDir, {
      date: typeof flags.date === 'string' ? flags.date : '',
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  throw new Error(`Unknown subcommand "${subcommand}". Expected "check" or "bump".`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
}
