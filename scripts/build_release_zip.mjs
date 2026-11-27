#!/usr/bin/env node
/**
 * @fileoverview Cross-platform release zip packager for `CodexStyle-agy-plugin`.
 *
 * Outputs `dist/CodexStyle-agy-plugin-v<version>.zip` with top-level folder `live-progress/`,
 * POSIX forward-slash paths, and 0755 executable permissions on `.sh`/`.mjs` scripts.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(__dirname);

const INCLUDE_FILES = [
  'plugin.json',
  'package.json',
  'hooks.json',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
  'install.ps1',
  'install.bat',
  'install.sh',
  'assets/logo.svg',
  'rules/AGENTS.md',
  'lib/progress_core.mjs',
  'lib/codex_stream.mjs',
  'hooks/progress_hook.mjs',
  'scripts/progress_cli.mjs',
  'skills/progress/SKILL.md',
  'sidecars/control_panel/package.json',
  'sidecars/control_panel/sidecar.json',
  'sidecars/control_panel/main.mjs',
  'sidecars/control_panel/index.html',
  'sidecars/control_panel/styles.css',
  'sidecars/control_panel/app.js',
];

function findPython() {
  for (const bin of ['python3', 'python']) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next binary name.
    }
  }
  return '';
}

function buildWithPython(pythonBin, rootDir, zipPath, files) {
  const pyScript = `
import os, sys, zipfile
root_dir, zip_path = sys.argv[1], sys.argv[2]
files = sys.argv[3:]
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for rel in files:
        full = os.path.join(root_dir, rel)
        arcname = "live-progress/" + rel.replace("\\\\", "/")
        zi = zipfile.ZipInfo(arcname)
        zi.compress_type = zipfile.ZIP_DEFLATED
        if rel.endswith(".sh") or rel.endswith(".mjs"):
            zi.external_attr = (0o100755 << 16)
        else:
            zi.external_attr = (0o100644 << 16)
        with open(full, "rb") as f:
            zf.writestr(zi, f.read())

with zipfile.ZipFile(zip_path, "r") as zf:
    bad = zf.testzip()
    if bad is not None:
        raise RuntimeError(f"Corrupted archive entry: {bad}")
    names = zf.namelist()
print(f"Verified {len(names)} entries in {zip_path}")
`;
  return execFileSync(pythonBin, ['-c', pyScript, rootDir, zipPath, ...files], {
    encoding: 'utf-8',
  });
}

function buildWithPowerShell(rootDir, zipPath, files) {
  const stageDir = join(dirname(zipPath), '.stage_zip', 'live-progress');
  rmSync(dirname(stageDir), { recursive: true, force: true });
  try {
    const script = `
$ErrorActionPreference = 'Stop'
$root = $args[0]
$stage = $args[1]
$zipPath = $args[2]
$rels = $args[3..($args.Length - 1)]
New-Item -ItemType Directory -Path $stage -Force | Out-Null
foreach ($r in $rels) {
  $src = Join-Path $root $r
  $dst = Join-Path $stage $r
  $parent = Split-Path -Path $dst -Parent
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  Copy-Item -Path $src -Destination $dst -Force
}
if (Test-Path $zipPath) { Remove-Item -Path $zipPath -Force }
Compress-Archive -Path $stage -DestinationPath $zipPath -CompressionLevel Optimal
`;
    execFileSync(
      'powershell',
      ['-NoProfile', '-Command', script, rootDir, stageDir, zipPath, ...files],
      { encoding: 'utf-8' },
    );
  } finally {
    rmSync(dirname(stageDir), { recursive: true, force: true });
  }
}

export function buildReleaseZip(rootDir = PLUGIN_ROOT) {
  const root = resolve(rootDir);
  const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf-8'));
  const version = String(manifest.version || '').trim();
  if (!version) {
    throw new Error('plugin.json missing version.');
  }

  for (const rel of INCLUDE_FILES) {
    if (!existsSync(join(root, rel))) {
      throw new Error(`Missing required distributable file: ${rel}`);
    }
  }

  const distDir = join(root, 'dist');
  mkdirSync(distDir, { recursive: true });
  const zipPath = join(distDir, `CodexStyle-agy-plugin-v${version}.zip`);
  if (existsSync(zipPath)) {
    rmSync(zipPath, { force: true });
  }

  const pyBin = findPython();
  if (pyBin) {
    const out = buildWithPython(pyBin, root, zipPath, INCLUDE_FILES).trim();
    if (out) console.log(out);
  } else if (process.platform === 'win32') {
    buildWithPowerShell(root, zipPath, INCLUDE_FILES);
  } else {
    throw new Error('Python 3 is required on POSIX platforms to set executable zip permissions.');
  }

  const size = statSync(zipPath).size;
  console.log(JSON.stringify({ ok: true, version, zipPath, bytes: size }, null, 2));
  return { ok: true, version, zipPath, bytes: size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildReleaseZip(PLUGIN_ROOT);
}
