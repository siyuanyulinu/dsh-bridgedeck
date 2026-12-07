#Requires -Version 5.1
<#
dsh-bridgedeck local rollback for DeepSeek Harness (DSH).

ASCII ONLY, on purpose (see install-local.ps1 for why).

What it does, in order:
  1. refuses to run while DeepSeek Harness is running
  2. finds the newest .rollback-dsh-bridgedeck-<stamp> backup (or -BackupDir)
  3. restores the profile manifests from that backup
  4. removes the dependency / bundle entry / config block if no backup was found
  5. removes the linked package from the profile node_modules
  6. optionally deletes the data directory (-PurgeData)
  7. tells you exactly what is left behind and why

What it does NOT do:
  * it does not delete DSH sessions. DSH 0.2.2-rc.5 exposes no session-delete
    API, so the dispatch sessions stay in the "BridgeDeck" workspace group.
    Archive them from the UI if they get in the way.

Usage:
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1 -PurgeData
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rollback-local.ps1 -DryRun

Exit codes: 0 success, 1 refused or failed, 2 needs attention
#>
[CmdletBinding()]
param(
    [string]$Profile = 'desktop',
    [string]$BackupDir = '',
    [switch]$PurgeData,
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

function Read-JsonFile([string]$path) {
    $raw = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
    return $raw | ConvertFrom-Json
}

function Write-JsonFile([string]$path, $object) {
    $json = $object | ConvertTo-Json -Depth 32
    [IO.File]::WriteAllText($path, $json, (New-Object Text.UTF8Encoding($false)))
}

Say ''
Say 'dsh-bridgedeck rollback'
Say '======================='

# ------------------------------------------------------------- 1. dsh idle
# Test hook: BRIDGEDECK_INSTALL_TEST=1 skips the running check but FORCES a dry
# run (see install-local.ps1 for the rationale).
if ($env:BRIDGEDECK_INSTALL_TEST -eq '1') {
    $DryRun = $true
    Notify 'BRIDGEDECK_INSTALL_TEST=1: running check skipped, forced -DryRun'
} else {
    $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
            $_.ProcessName -match 'DeepSeek' -or ($_.MainWindowTitle -and $_.MainWindowTitle -match 'DeepSeek Harness')
        })
    if ($running.Count -gt 0) {
        $names = ($running | ForEach-Object { "$($_.ProcessName) (pid $($_.Id))" }) -join ', '
        Die "DeepSeek Harness is running: $names. Quit DSH completely first, then run this script again."
    }
    Ok 'DeepSeek Harness is not running'
}

# --------------------------------------------------------------- 2. profile
if ($env:DSH_PROFILE_DIR -and (Test-Path -LiteralPath (Join-Path $env:DSH_PROFILE_DIR 'package.json'))) {
    $profileDir = $env:DSH_PROFILE_DIR
} else {
    if (-not $env:USERPROFILE) { Die 'USERPROFILE is not set' }
    $profileDir = Join-Path (Join-Path $env:USERPROFILE '.dsh\profiles') $Profile
}
if (-not (Test-Path -LiteralPath (Join-Path $profileDir 'package.json'))) {
    Die "profile not found: $profileDir (pass -Profile <name> or set DSH_PROFILE_DIR)"
}
$profileDir = (Resolve-Path -LiteralPath $profileDir).Path
Ok "profile: $profileDir"

$profilePkgPath = Join-Path $profileDir 'package.json'
$patchPath = Join-Path $profileDir 'cordis.patch.yml'

# ---------------------------------------------------------------- 3. backup
if (-not $BackupDir) {
    $candidates = @(Get-ChildItem -LiteralPath $profileDir -Directory -Filter '.rollback-dsh-bridgedeck-*' -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending)
    if ($candidates.Count -gt 0) { $BackupDir = $candidates[0].FullName }
}
if ($BackupDir -and -not (Test-Path -LiteralPath $BackupDir -PathType Container)) {
    Die "backup directory not found: $BackupDir"
}

if ($DryRun) {
    if ($BackupDir) { Say "would restore from: $BackupDir" } else { Say 'no backup found: would strip the entries from package.json and the patch by hand' }
    Say "would remove: $profileDir\node_modules\dsh-bridgedeck"
    if ($PurgeData) { Say 'would delete the data directory recorded in install-report.json' } else { Say 'would keep the data directory (pass -PurgeData to delete it)' }
    Say 'dry run: nothing was written'
    exit 0
}

$restored = @()
if ($BackupDir) {
    foreach ($name in @('package.json', 'cordis.patch.yml', 'cordis.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml')) {
        $source = Join-Path $BackupDir $name
        if (Test-Path -LiteralPath $source) {
            Copy-Item -LiteralPath $source -Destination (Join-Path $profileDir $name) -Force
            $restored += $name
        }
    }
    if ($restored.Count -gt 0) { Ok ("restored: " + ($restored -join ', ') + " from $BackupDir") }
} else {
    Notify 'no backup directory found; removing the entries by hand'
}

# --------------------------------------------- 4. manual cleanup (no backup)
if (-not $BackupDir -or $restored -notcontains 'package.json') {
    $pkg = Read-JsonFile $profilePkgPath
    if ($pkg.PSObject.Properties['dependencies'] -and $pkg.dependencies.PSObject.Properties['dsh-bridgedeck']) {
        $pkg.dependencies.PSObject.Properties.Remove('dsh-bridgedeck')
        Ok 'dependency dsh-bridgedeck removed'
    }
    if ($pkg.PSObject.Properties['dsh'] -and $pkg.dsh.PSObject.Properties['profile'] -and $pkg.dsh.profile.PSObject.Properties['bundles']) {
        $kept = @($pkg.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-bridgedeck' })
        if ($kept.Count -ne @($pkg.dsh.profile.bundles).Count) {
            $pkg.dsh.profile.bundles = $kept
            Ok 'bundle entry dsh-bridgedeck removed'
        }
    }
    Write-JsonFile $profilePkgPath $pkg
}

if (-not $BackupDir -or $restored -notcontains 'cordis.patch.yml') {
    if (Test-Path -LiteralPath $patchPath) {
        $text = [IO.File]::ReadAllText($patchPath, [Text.Encoding]::UTF8)
        $pattern = '(?s)\r?\n# >>> dsh-bridgedeck \(install-local\).*?# <<< dsh-bridgedeck \(install-local\)'
        if ($text -match $pattern) {
            $text = [regex]::Replace($text, $pattern, '')
            [IO.File]::WriteAllText($patchPath, $text, (New-Object Text.UTF8Encoding($false)))
            Ok 'config block removed from cordis.patch.yml'
        }
    }
}

# ------------------------------------------------------- 5. linked package
$linked = Join-Path $profileDir 'node_modules\dsh-bridgedeck'
if (Test-Path -LiteralPath $linked) {
    $item = Get-Item -LiteralPath $linked -Force
    try {
        Remove-Item -LiteralPath $linked -Recurse -Force -ErrorAction Stop
        Ok "removed: $linked"
    } catch {
        Warn "could not remove $linked ($($_.Exception.Message)); remove it by hand if it is a junction"
    }
} else {
    Notify 'node_modules\dsh-bridgedeck not present'
}

# --------------------------------------------------------------- 6. pnpm
$pnpmState = 'skipped'
if (-not $SkipPnpm) {
    $pnpm = Get-Command pnpm -ErrorAction SilentlyContinue
    if ($pnpm) {
        Push-Location $profileDir
        try { & pnpm install --ignore-scripts; $code = $LASTEXITCODE } finally { Pop-Location }
        if ($code -eq 0) { $pnpmState = 'ok'; Ok 'pnpm install finished (profile hardened)' }
        else { $pnpmState = "failed($code)"; Warn "pnpm install exited with $code; run it by hand in $profileDir" }
    } else {
        $pnpmState = 'missing'
        Warn 'pnpm not found; run "pnpm install" in the profile directory by hand'
    }
}

# ----------------------------------------------------------- 7. data + rest
$dataDir = ''
$reportPath = ''
$searchRoots = @()
if ($env:USERPROFILE) { $searchRoots += (Join-Path $env:USERPROFILE '.dsh-bridgedeck') }
$cwdParent = Split-Path -Parent (Get-Location).Path
if ($cwdParent) { $searchRoots += (Join-Path $cwdParent 'dsh-bridgedeck') }
foreach ($root in $searchRoots) {
    $candidate = Join-Path $root 'install-report.json'
    if (Test-Path -LiteralPath $candidate) {
        $reportPath = $candidate
        $dataDir = $root
        break
    }
}

$dataState = 'kept'
if ($dataDir) {
    if ($PurgeData) {
        try {
            Remove-Item -LiteralPath $dataDir -Recurse -Force -ErrorAction Stop
            $dataState = 'deleted'
            Ok "data directory deleted: $dataDir"
        } catch {
            $dataState = 'delete-failed'
            Warn "could not delete $dataDir ($($_.Exception.Message))"
        }
    } else {
        Notify "data directory kept: $dataDir (pass -PurgeData to delete it)"
    }
} else {
    Notify 'data directory not detected (no install-report.json found); nothing to delete'
}

# ---------------------------------------------------------------- 8. report
Say ''
Ok 'rollback complete'
$backupLabel = '(none used)'
if ($BackupDir) { $backupLabel = $BackupDir }
Say "  profile : $profileDir"
Say "  backup  : $backupLabel"
Say "  data    : $dataDir ($dataState)"
Say "  pnpm    : $pnpmState"
Say ''
Say 'Left behind on purpose:'
Say '  * the .rollback-dsh-bridgedeck-* backups in the profile directory (delete them yourself once satisfied)'
Say '  * DSH sessions created by dispatches: they stay in the "BridgeDeck" workspace group.'
Say '    DSH 0.2.2-rc.5 has no session-delete API; archive them from the UI if needed.'
if ($pnpmState -eq 'missing' -or $pnpmState -like 'failed*') { exit 2 }
exit 0
