#Requires -Version 5.1
<#
dsh-bridgedeck local installer for DeepSeek Harness (DSH).

ASCII ONLY, on purpose:
  Windows PowerShell 5.1 decodes a .ps1 file as GBK when it has no BOM, which
  silently corrupts non-ASCII literals. Keep every byte ASCII so this script
  behaves the same under Windows PowerShell 5.1 and PowerShell 7.

What it does, in order:
  1. refuses to run while DeepSeek Harness is running
  2. resolves the profile directory and the data directory
  3. backs up the profile manifests into .rollback-dsh-bridgedeck-<stamp>\
  4. registers this repo as a bundle in the profile package.json
  5. writes the plugin config row (dataDir / sandboxDir) into the profile patch
  6. runs pnpm install in the profile (skip with -SkipPnpm)

Usage:
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1 -DataDir D:\work\bd-data
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-local.ps1 -DryRun

Exit codes: 0 success, 1 refused or failed, 2 needs attention (manual step left)
#>
[CmdletBinding()]
param(
    [string]$Profile = 'desktop',
    [string]$DataDir = '',
    [string]$RepoDir = '',
    [string]$Workspace = '',
    [switch]$SkipPnpm,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

function Say([string]$text) { Write-Host $text }
function Notify([string]$text) { Write-Host "NOTE  $text" -ForegroundColor Cyan }
function Warn([string]$text) { Write-Host "WARN  $text" -ForegroundColor Yellow }
function Ok([string]$text) { Write-Host "OK    $text" -ForegroundColor Green }
function Die([string]$text) { Write-Host "ERROR $text" -ForegroundColor Red; exit 1 }

function Test-Writable([string]$dir) {
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return $false }
    $probe = Join-Path $dir ('.bd-write-probe-' + [guid]::NewGuid().ToString('N'))
    try {
        $null = New-Item -ItemType File -Path $probe -Force
        Remove-Item -LiteralPath $probe -Force
        return $true
    } catch {
        return $false
    }
}

function Read-JsonFile([string]$path) {
    $raw = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
    return $raw | ConvertFrom-Json
}

function Write-JsonFile([string]$path, $object) {
    $json = $object | ConvertTo-Json -Depth 32
    [IO.File]::WriteAllText($path, $json, (New-Object Text.UTF8Encoding($false)))
}

Say ''
Say 'dsh-bridgedeck installer'
Say '========================'

# ---------------------------------------------------------------- 1. repo
if (-not $RepoDir) { $RepoDir = Split-Path -Parent $PSScriptRoot }
if (-not (Test-Path -LiteralPath $RepoDir -PathType Container)) { Die "repo directory not found: $RepoDir" }
$RepoDir = (Resolve-Path -LiteralPath $RepoDir).Path
$manifestPath = Join-Path $RepoDir 'package.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { Die "not a dsh-bridgedeck checkout (no package.json): $RepoDir" }
$manifest = Read-JsonFile $manifestPath
if ($manifest.name -ne 'dsh-bridgedeck') { Die "unexpected package name '$($manifest.name)' (expected dsh-bridgedeck)" }
if (-not (Test-Path -LiteralPath (Join-Path $RepoDir 'src\index.js'))) { Die "repo is missing src\index.js" }
Ok "repo: $RepoDir (version $($manifest.version))"

# ------------------------------------------------------------- 2. dsh idle
# Test hook: BRIDGEDECK_INSTALL_TEST=1 skips the running check but FORCES a dry
# run, so it can never write while DSH is up (used by the P3 acceptance run).
if ($env:BRIDGEDECK_INSTALL_TEST -eq '1') {
    $DryRun = $true
    Notify 'BRIDGEDECK_INSTALL_TEST=1: running check skipped, forced -DryRun'
} else {
    $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
            $_.ProcessName -match 'DeepSeek' -or ($_.MainWindowTitle -and $_.MainWindowTitle -match 'DeepSeek Harness')
        })
    if ($running.Count -gt 0) {
        $names = ($running | ForEach-Object { "$($_.ProcessName) (pid $($_.Id))" }) -join ', '
        Die "DeepSeek Harness is running: $names. Quit DSH completely first (no tray process left), then run this script again."
    }
    Ok 'DeepSeek Harness is not running'
}

# --------------------------------------------------------------- 3. profile
if ($env:DSH_PROFILE_DIR -and (Test-Path -LiteralPath (Join-Path $env:DSH_PROFILE_DIR 'package.json'))) {
    $profileDir = $env:DSH_PROFILE_DIR
    Notify "profile directory from DSH_PROFILE_DIR"
} else {
    if (-not $env:USERPROFILE) { Die 'USERPROFILE is not set' }
    $profileDir = Join-Path (Join-Path $env:USERPROFILE '.dsh\profiles') $Profile
}
if (-not (Test-Path -LiteralPath (Join-Path $profileDir 'package.json'))) {
    Die "profile not found: $profileDir (pass -Profile <name> or set DSH_PROFILE_DIR)"
}
$profileDir = (Resolve-Path -LiteralPath $profileDir).Path
Ok "profile: $profileDir"

# -------------------------------------------------------------- 4. data dir
if ($DataDir) {
    $DataDir = [IO.Path]::GetFullPath($DataDir)
    Notify "data directory given on the command line: $DataDir"
} else {
    $base = if ($Workspace) { $Workspace } else { (Get-Location).Path }
    $parent = Split-Path -Parent $base
    $defaultDir = Join-Path $parent 'dsh-bridgedeck'
    if ((Test-Path -LiteralPath $parent -PathType Container) -and (Test-Writable $parent)) {
        $DataDir = $defaultDir
        Notify "data directory defaults to the parent of the workspace: $DataDir"
    } else {
        if (-not $env:USERPROFILE) { Die 'USERPROFILE is not set; pass -DataDir explicitly' }
        $DataDir = Join-Path $env:USERPROFILE '.dsh-bridgedeck'
        Warn "parent of the workspace is missing or not writable; falling back to $DataDir"
    }
}
$sandboxDir = Join-Path $DataDir 'sandbox'
# Edge case: running this script from inside the repo makes the default rule
# resolve to "data directory = the repository itself". Keeping data next to code
# is dirty and easy to delete by accident, so switch to a sibling directory.
$dataFull = [IO.Path]::GetFullPath($DataDir).TrimEnd('\', '/')
if ($dataFull -eq $RepoDir.TrimEnd('\', '/')) {
    $DataDir = Join-Path (Split-Path -Parent $RepoDir) 'bridgedeck-data'
    $sandboxDir = Join-Path $DataDir 'sandbox'
    Warn "data directory would have been the repository itself; using $DataDir instead"
}
Ok "data directory: $DataDir"

if ($DryRun) {
    Notify 'dry run: nothing was written'
    Say "would back up profile files into $profileDir\.rollback-dsh-bridgedeck-<stamp>"
    Say "would add dependency dsh-bridgedeck = link:$($RepoDir -replace '\\', '/')"
    Say "would add bundle 'dsh-bridgedeck' to dsh.profile.bundles"
    Say "would write config dataDir / sandboxDir into $profileDir\cordis.patch.yml"
    if (-not $SkipPnpm) { Say 'would run pnpm install in the profile directory' }
    exit 0
}

# --------------------------------------------------------------- 5. backup
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $profileDir ('.rollback-dsh-bridgedeck-' + $stamp)
$null = New-Item -ItemType Directory -Path $backupDir -Force
$backedUp = @()
foreach ($name in @('package.json', 'cordis.patch.yml', 'cordis.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml')) {
    $source = Join-Path $profileDir $name
    if (Test-Path -LiteralPath $source) {
        Copy-Item -LiteralPath $source -Destination (Join-Path $backupDir $name) -Force
        $backedUp += $name
    }
}
Ok ("backup: $backupDir (" + ($backedUp -join ', ') + ')')

# ---------------------------------------------------- 6. package.json edits
$profilePkgPath = Join-Path $profileDir 'package.json'
$profilePkg = Read-JsonFile $profilePkgPath
$linkSpec = 'link:' + ($RepoDir -replace '\\', '/')

if (-not $profilePkg.PSObject.Properties['dependencies']) {
    $profilePkg | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) -Force
}
$profilePkg.dependencies | Add-Member -NotePropertyName 'dsh-bridgedeck' -NotePropertyValue $linkSpec -Force
Ok "dependency set: dsh-bridgedeck = $linkSpec"

if (-not $profilePkg.PSObject.Properties['dsh']) {
    $profilePkg | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{ profile = [pscustomobject]@{ bundles = @() } }) -Force
}
if (-not $profilePkg.dsh.PSObject.Properties['profile']) {
    $profilePkg.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{ bundles = @() }) -Force
}
if (-not $profilePkg.dsh.profile.PSObject.Properties['bundles']) {
    $profilePkg.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue @() -Force
}
$bundles = @($profilePkg.dsh.profile.bundles)
if ($bundles -notcontains 'dsh-bridgedeck') {
    $profilePkg.dsh.profile.bundles = @($bundles + 'dsh-bridgedeck')
    Ok "bundle registered: $($profilePkg.dsh.profile.bundles -join ', ')"
} else {
    Notify 'bundle already registered'
}
Write-JsonFile $profilePkgPath $profilePkg
Ok "profile package.json updated"

# -------------------------------------------------------- 7. patch yml edits
$patchPath = Join-Path $profileDir 'cordis.patch.yml'
$markerStart = '# >>> dsh-bridgedeck (install-local)'
$markerEnd = '# <<< dsh-bridgedeck (install-local)'
$quotedData = $DataDir -replace "'", "''"
$quotedSandbox = $sandboxDir -replace "'", "''"
$block = @(
    $markerStart
    '- id: dsh-bridgedeck'
    "  name: 'dsh-bridgedeck'"
    '  config:'
    "    dataDir: '$quotedData'"
    "    sandboxDir: '$quotedSandbox'"
    $markerEnd
) -join "`r`n"

$text = ''
if (Test-Path -LiteralPath $patchPath) {
    $text = [IO.File]::ReadAllText($patchPath, [Text.Encoding]::UTF8)
}
if (-not $text.TrimEnd().EndsWith($markerEnd)) {
    $pattern = '(?s)# >>> dsh-bridgedeck \(install-local\).*?# <<< dsh-bridgedeck \(install-local\)'
    if ($text -match $pattern) {
        $text = [regex]::Replace($text, $pattern, $block)
        Notify 'existing dsh-bridgedeck block replaced'
    } else {
        if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { $text += "`r`n" }
        $text = $text + "`r`n" + $block + "`r`n"
        Notify 'dsh-bridgedeck block appended'
    }
    [IO.File]::WriteAllText($patchPath, $text, (New-Object Text.UTF8Encoding($false)))
}
Ok "profile patch updated: $patchPath"

# ---------------------------------------------------------------- 8. data dir
$null = New-Item -ItemType Directory -Path $DataDir -Force
$null = New-Item -ItemType Directory -Path $sandboxDir -Force
Ok "data directory ready: $DataDir"

# ------------------------------------------------------------------ 9. pnpm
$pnpmState = 'skipped'
if (-not $SkipPnpm) {
    $pnpm = Get-Command pnpm -ErrorAction SilentlyContinue
    if (-not $pnpm) {
        $pnpmState = 'missing'
        Warn 'pnpm was not found on PATH; run "pnpm install" in the profile directory manually'
    } else {
        Push-Location $profileDir
        try {
            # Workaround for pnpm 12 on Windows: existing directory junctions in
            # node_modules (from other link: plugins) can trigger os error 5 when
            # pnpm refreshes node_modules. Unlinking only the junction reparse
            # point leaves target folders untouched and lets pnpm recreate them.
            $nmDir = Join-Path $profileDir 'node_modules'
            if (Test-Path -LiteralPath $nmDir) {
                Get-ChildItem -LiteralPath $nmDir -Force -ErrorAction SilentlyContinue | ForEach-Object {
                    if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                        try { [IO.Directory]::Delete($_.FullName, $false) } catch {}
                    }
                }
            }
            & pnpm install --ignore-scripts
            $code = $LASTEXITCODE
        } finally {
            Pop-Location
        }
        if ($code -ne 0) {
            $pnpmState = "failed($code)"
            Die "pnpm install failed with exit code $code (restore from $backupDir and fix, then retry)"
        }
        $pnpmState = 'ok'
        Ok 'pnpm install finished'
    }
}

# --------------------------------------------------------------- 10. report
$report = [pscustomobject]@{
    installedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    repo = $RepoDir
    version = $manifest.version
    profile = $profileDir
    dataDir = $DataDir
    sandboxDir = $sandboxDir
    backupDir = $backupDir
    pnpm = $pnpmState
    nextSteps = @(
        'Start DeepSeek Harness and open Plugins: the BridgeDeck row must be enabled.'
        'Check http://127.0.0.1:51688/health for a JSON response.'
        'Open the BridgeDeck console from the sidebar; the settings section shows the data directory.'
    )
}
$reportPath = Join-Path $DataDir 'install-report.json'
Write-JsonFile $reportPath $report

Say ''
Ok 'install complete'
Say "  profile : $profileDir"
Say "  data    : $DataDir"
Say "  backup  : $backupDir"
Say "  report  : $reportPath"
Say ''
Say 'Next: start DSH, then'
Say '  1) Plugins -> BridgeDeck should be enabled (restart once if the row is new)'
Say '  2) curl http://127.0.0.1:51688/health'
Say '  3) sidebar -> BridgeDeck console'
Say ''
Say 'Rollback: scripts\rollback-local.ps1 (add -PurgeData to delete the data directory)'
if ($pnpmState -eq 'missing') { exit 2 }
exit 0
