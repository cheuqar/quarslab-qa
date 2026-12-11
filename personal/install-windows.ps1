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
$qaInstall = Join-Path $env:LOCALAPPDATA ('quarslab QA Apps\' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $qaInstall -Force | Out-Null
Expand-Archive -LiteralPath $qaZip -DestinationPath $qaInstall
$qaApp = Join-Path $qaInstall $qaName
Write-Output "Installed in $qaApp"
Write-Output 'Use Start QA Demo.cmd for practice, Start QA.cmd for your sites, and Stop QA.cmd to stop.'
$qaCommand = Join-Path $qaApp 'Start QA Demo.cmd'
$qaArguments = @("--port=$Port", "--demo-port=$DemoPort")
if ($NoOpen) { $qaArguments += '--no-open' }
& $qaCommand @qaArguments
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
