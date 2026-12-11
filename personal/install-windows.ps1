param(
  [switch]$NoOpen,
  [ValidateRange(1024,65535)][int]$Port = 3080,
  [ValidateRange(1024,65535)][int]$DemoPort = 3082
)
$ErrorActionPreference = 'Stop'
$qaPlatform = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
if ($qaPlatform -ne 'X64' -or $env:OS -ne 'Windows_NT') {
  throw 'This installer requires x64 Windows.'
}
$qaName = 'quarslab-qa-personal-p5-ab-preview-win32-x64'
$qaZip = Join-Path $PSScriptRoot ($qaName + '.zip')
if (!(Test-Path -LiteralPath $qaZip -PathType Leaf) -or !(Test-Path -LiteralPath "$qaZip.sha256" -PathType Leaf)) {
  throw "Place the $qaName.zip archive and its .sha256 file beside this installer."
}
$qaExpected = ((Get-Content -LiteralPath "$qaZip.sha256" -TotalCount 1) -split '\s+')[0]
$qaActual = (Get-FileHash -LiteralPath $qaZip -Algorithm SHA256).Hash
if ($qaExpected -notmatch '\A[0-9a-fA-F]{64}\z' -or $qaActual -ne $qaExpected) {
  throw 'Archive SHA-256 mismatch. Verify the ZIP and checksum with the provider.'
}
$qaTar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (!(Test-Path -LiteralPath $qaTar -PathType Leaf)) {
  throw 'Windows tar.exe is required to extract this preview.'
}
$qaApps = Join-Path $env:LOCALAPPDATA 'quarslab QA Apps'
$qaInstall = Join-Path $qaApps ([guid]::NewGuid().ToString())
$qaStage = $qaInstall + '.installing'
New-Item -ItemType Directory -Path $qaApps -Force | Out-Null
New-Item -ItemType Directory -Path $qaStage | Out-Null
try {
  & $qaTar -xf $qaZip -C $qaStage
  if ($LASTEXITCODE -ne 0) {
    throw "Windows tar.exe could not extract the preview (exit $LASTEXITCODE)."
  }
  $qaStagedApp = Join-Path $qaStage $qaName
  foreach ($qaRequired in @('Start QA Demo.cmd', 'Start QA.cmd', 'Stop QA.cmd', 'runtime\node.exe', 'runtime\release.json')) {
    if (!(Test-Path -LiteralPath (Join-Path $qaStagedApp $qaRequired) -PathType Leaf)) {
      throw "The preview archive is missing $qaRequired. Get a complete ZIP from your provider."
    }
  }
  [System.IO.Directory]::Move($qaStagedApp, $qaInstall)
} finally {
  try {
    Remove-Item -LiteralPath $qaStage -Recurse -Force -ErrorAction Stop
  } catch {
    Write-Warning "Windows could not remove the incomplete installation in $qaStage."
  }
}
Write-Output "Installed in $qaInstall"
Write-Output 'Use Start QA Demo.cmd for practice, Start QA.cmd for your sites, and Stop QA.cmd to stop.'
$qaCommand = Join-Path $qaInstall 'Start QA Demo.cmd'
$qaArguments = @("--port=$Port", "--demo-port=$DemoPort")
if ($NoOpen) { $qaArguments += '--no-open' }
& $qaCommand @qaArguments
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
