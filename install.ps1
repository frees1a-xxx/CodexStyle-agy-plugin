<#
.SYNOPSIS
  Install or update the `live-progress` Antigravity plugin into ~/.gemini/config/plugins/live-progress in-place.
#>
[CmdletBinding()]
param(
  [string]$TargetRoot = (Join-Path $HOME ".gemini\config\plugins\live-progress"),
  [switch]$SyncCli
)

$ErrorActionPreference = "Stop"
$SourceRoot = $PSScriptRoot

$FilesToCopy = @(
  "package.json",
  "plugin.json",
  "hooks.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md"
)

$DirsToCopy = @(
  "assets",
  "rules",
  "lib",
  "hooks",
  "scripts",
  "skills",
  "sidecars"
)

function Copy-PluginInPlace {
  param([string]$DestRoot)

  New-Item -ItemType Directory -Path $DestRoot -Force | Out-Null

  foreach ($file in $FilesToCopy) {
    $src = Join-Path $SourceRoot $file
    if (Test-Path $src) {
      Copy-Item -Path $src -Destination (Join-Path $DestRoot $file) -Force
    }
  }

  foreach ($dir in $DirsToCopy) {
    $srcDir = Join-Path $SourceRoot $dir
    if (Test-Path $srcDir) {
      Get-ChildItem -Path $srcDir -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($SourceRoot.Length).TrimStart('\', '/')
        $dest = Join-Path $DestRoot $rel
        $destParent = Split-Path -Path $dest -Parent
        if (-not (Test-Path $destParent)) {
          New-Item -ItemType Directory -Path $destParent -Force | Out-Null
        }
        Copy-Item -Path $_.FullName -Destination $dest -Force
      }
    }
  }
}

Copy-PluginInPlace -DestRoot $TargetRoot
Write-Host "Installed/updated live-progress plugin in-place at: $TargetRoot"

$CliPluginsDir = Join-Path $HOME ".gemini\antigravity-cli\plugins"
if ($SyncCli -or (Test-Path $CliPluginsDir)) {
  $CliTarget = Join-Path $CliPluginsDir "live-progress"
  Copy-PluginInPlace -DestRoot $CliTarget
  Write-Host "Synced live-progress plugin for agy CLI at: $CliTarget"
}
