<#
.SYNOPSIS
  One-time helper: creates the Android release signing key for Hurricane Controls and stores it
  as the four GitHub Actions secrets the Android release workflow needs.

.DESCRIPTION
  Run it on Windows (PowerShell 5.1 or 7). It will:
    1. find keytool (installing a free JDK with winget if you have none),
    2. ask you for a password (typed twice, never shown, never written to disk),
    3. create hurricane-release.keystore next to where you run it,
    4. print the key's fingerprint,
    5. set ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and
       ANDROID_KEY_PASSWORD on the GitHub repository (using the `gh` tool if it is installed and
       signed in), or otherwise copy the keystore text to your clipboard and tell you where to paste it.

  It refuses to overwrite an existing keystore: replacing the key would stop every installed copy
  of the app from updating. The password and the keystore text are never printed.

.PARAMETER KeystorePath   Where to write the keystore. Default: .\hurricane-release.keystore
.PARAMETER Alias          Key alias. Default: hurricane (the workflow expects this unless you change the secret)
.PARAMETER Repo           owner/name of the GitHub repository. Default: awwgeez-its-drew/hurricane-controls
.PARAMETER NoGitHub       Create the keystore only; do not touch GitHub or the clipboard.
.PARAMETER DryRun         Show what would happen without creating anything.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\mobile\scripts\make-signing-key.ps1
#>
[CmdletBinding()]
param(
  [string]$KeystorePath = (Join-Path (Get-Location).Path 'hurricane-release.keystore'),
  [ValidatePattern('^[A-Za-z0-9_-]{1,32}$')]
  [string]$Alias = 'hurricane',
  [ValidatePattern('^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')]
  [string]$Repo = 'awwgeez-its-drew/hurricane-controls',
  [switch]$NoGitHub,
  [switch]$DryRun
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Say($m)  { Write-Host $m }
function Step($m) { Write-Host ''; Write-Host "== $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host $m -ForegroundColor Yellow }
function Stop-Script($m) { Write-Host ''; Write-Host "STOPPED: $m" -ForegroundColor Red; exit 1 }

# ------ 1. keytool ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
function Find-Keytool {
  $cmd = Get-Command keytool -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $roots = @(
    $env:JAVA_HOME,
    (Join-Path $env:ProgramFiles 'Eclipse Adoptium'),
    (Join-Path $env:ProgramFiles 'Java'),
    (Join-Path $env:ProgramFiles 'Microsoft'),
    (Join-Path $env:ProgramFiles 'Android\Android Studio\jbr'),
    (Join-Path $env:ProgramFiles 'Android\Android Studio\jre')
  ) | Where-Object { $_ -and (Test-Path $_) }
  foreach ($r in $roots) {
    $hit = Get-ChildItem -Path $r -Recurse -Filter keytool.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { return $hit.FullName }
  }
  return $null
}

Step 'Checking for keytool (part of Java)'
$keytool = Find-Keytool
if (-not $keytool) {
  Say 'Java was not found.'
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) { Stop-Script 'Install a JDK (https://adoptium.net, version 21), then run this script again.' }
  if ($DryRun) {
    Say '[dry run] would run: winget install --id EclipseAdoptium.Temurin.21.JDK -e'
    $keytool = 'keytool'
  } else {
    Say 'Installing the free Temurin JDK 21 with winget (a Windows prompt may appear)...'
    & winget install --id EclipseAdoptium.Temurin.21.JDK -e --accept-package-agreements --accept-source-agreements
    $keytool = Find-Keytool
    if (-not $keytool) { Stop-Script 'Java installed, but keytool was not found. Close this window, open a new one, and run the script again.' }
  }
}
Say "Using $keytool"

# ------ 2. refuse to overwrite ------------------------------------------------------------------------------------------------------------------------------------------------------
$KeystorePath = [IO.Path]::GetFullPath($KeystorePath)
if (Test-Path -LiteralPath $KeystorePath) {
  Stop-Script "$KeystorePath already exists. Not touching it: replacing the signing key would stop installed copies of the app from updating. Move or rename it if you really want a new one."
}

# ------ 3. password ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
function ConvertTo-Plain([Security.SecureString]$s) {
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

$plain = $null
if (-not $DryRun) {
  Step 'Choose a password for the key'
  Say 'Pick something long and keep it in your password manager. If you lose it you cannot release updates.'
  Say 'Use letters, numbers and ordinary punctuation (at least 8 characters).'
  $s1 = Read-Host 'Password' -AsSecureString
  $s2 = Read-Host 'Type it again' -AsSecureString
  $plain = ConvertTo-Plain $s1
  $again = ConvertTo-Plain $s2
  if ($plain -ne $again)   { Stop-Script 'The two passwords did not match. Nothing was created.' }
  if ($plain.Length -lt 8) { Stop-Script 'Use at least 8 characters. Nothing was created.' }
  if ($plain -match '[\r\n]') { Stop-Script 'The password cannot contain line breaks.' }
  Remove-Variable again, s1, s2
}

# ------ 4. create the keystore ------------------------------------------------------------------------------------------------------------------------------------------------------
Step 'Creating the signing key'
$dn = 'CN=Hurricane Controls, O=Hurricane Controls'
if ($DryRun) {
  Say "[dry run] would create $KeystorePath (alias $Alias, RSA 4096, valid ~27 years, PKCS12)"
} else {
  # The password reaches keytool through an environment variable, so it never appears on a command line.
  $env:HC_KS_PASS = $plain
  try {
    $ErrorActionPreference = 'Continue'   # Windows PowerShell 5.1 turns native stderr text into errors otherwise
    & $keytool -genkeypair -keystore $KeystorePath -alias $Alias -keyalg RSA -keysize 4096 -validity 10000 `
      -storetype PKCS12 -dname $dn -storepass:env HC_KS_PASS -keypass:env HC_KS_PASS 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $KeystorePath)) { Stop-Script 'keytool could not create the key.' }

    Say "Created $KeystorePath"
    Step 'Fingerprint (SHA-256), for your records'
    $out = & $keytool -list -v -keystore $KeystorePath -alias $Alias -storepass:env HC_KS_PASS 2>&1
    $fp = $out | Where-Object { $_ -match 'SHA-?256:' } | Select-Object -First 1
    if ($fp) { Say ($fp.Trim()) } else { Warn 'Could not read the fingerprint (the key was still created).' }
  } finally {
    Remove-Item Env:\HC_KS_PASS -ErrorAction SilentlyContinue
  }
}

Warn ''
Warn 'BACK UP hurricane-release.keystore AND the password now (password manager + a second copy of the file).'
Warn 'If either is lost, everyone must uninstall and reinstall the app to get future updates.'

# ------ 5. GitHub secrets ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
if ($NoGitHub) {
  Say ''
  Say 'Skipped GitHub (-NoGitHub). See mobile/README.md to add the four secrets by hand.'
  $plain = $null
  exit 0
}

Step "Saving the four secrets on $Repo"
$names = 'ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'

if ($DryRun) {
  Say "[dry run] would set: $($names -join ', ') using gh (or copy the keystore text to the clipboard if gh is unavailable)"
  exit 0
}

$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($KeystorePath))
$gh = Get-Command gh -ErrorAction SilentlyContinue
$ghReady = $false
if ($gh) {
  $ErrorActionPreference = 'Continue'
  & gh auth status *> $null
  $ghReady = ($LASTEXITCODE -eq 0)
}

if ($ghReady) {
  $existing = @()
  $ErrorActionPreference = 'Continue'
  try { $existing = @(& gh secret list --repo $Repo 2>$null | ForEach-Object { ($_ -split '\s+')[0] }) } catch { }
  $clash = $names | Where-Object { $existing -contains $_ }
  if ($clash) {
    Warn "These secrets already exist on ${Repo}: $($clash -join ', ')"
    $ans = Read-Host 'Type REPLACE to overwrite them with this new key (anything else leaves GitHub unchanged)'
    if ($ans -cne 'REPLACE') {
      Say 'Leaving GitHub unchanged. The keystore file was still created.'
      $plain = $null; $b64 = $null
      exit 0
    }
  }
  try {
    $values = [ordered]@{
      ANDROID_KEYSTORE_BASE64   = $b64
      ANDROID_KEYSTORE_PASSWORD = $plain
      ANDROID_KEY_ALIAS         = $Alias
      ANDROID_KEY_PASSWORD      = $plain
    }
    foreach ($k in $values.Keys) {
      $values[$k] | & gh secret set $k --repo $Repo
      if ($LASTEXITCODE -ne 0) { throw "gh could not set $k" }
      Say "  set $k"
    }
    Say ''
    Say 'Done. All four secrets are saved. Next: merge the Android PR, then Actions > Android > Run workflow.'
  } catch {
    Warn "Could not save the secrets with gh: $($_.Exception.Message)"
    Warn 'The keystore file was created. Re-run with the secrets added by hand (mobile/README.md).'
    exit 1
  } finally {
    $plain = $null; $b64 = $null; $values = $null
  }
} else {
  Say 'The GitHub command-line tool (gh) is not installed or not signed in, so here is the manual way:'
  try {
    Set-Clipboard -Value $b64
    Say '  The keystore text is now on your clipboard (it is not shown here).'
  } catch {
    Warn '  Could not use the clipboard. Create it yourself in PowerShell with:'
    Say  "    [Convert]::ToBase64String([IO.File]::ReadAllBytes('$KeystorePath')) | Set-Clipboard"
  }
  Say ''
  Say "  1. Open https://github.com/$Repo/settings/secrets/actions/new"
  Say '  2. Name: ANDROID_KEYSTORE_BASE64     Secret: paste (Ctrl+V)  -> Add secret'
  Say '  3. Add three more, one at a time:'
  Say '       ANDROID_KEYSTORE_PASSWORD  = the password you just chose'
  Say "       ANDROID_KEY_ALIAS          = $Alias"
  Say '       ANDROID_KEY_PASSWORD       = the same password again'
  Say '  4. Clear your clipboard afterwards (Win+V, then Clear all).'
  $plain = $null; $b64 = $null
}
