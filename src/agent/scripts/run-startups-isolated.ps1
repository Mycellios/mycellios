[CmdletBinding()]
param(
  [ValidateSet('Check', 'Prepare', 'Test')][string]$Phase = 'Check',
  [string]$OutputDirectory,
  [string]$Scheduler = 'C:\Users\Daniel\Documents\Codex\2026-10-07\mira-x20\outputs\limite-tareas\compilar.ps1',
  [switch]$Scheduled
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$docker = Get-Command docker -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$missing = @()
if (-not (Test-Path -LiteralPath $Scheduler -PathType Leaf)) { $missing += "scheduler: $Scheduler" }
if (-not $docker) { $missing += 'Docker CLI in PATH' }
if (-not $IsWindows) { $missing += 'Windows local scheduler host' }
if ($missing.Count) {
  [pscustomobject]@{ passed = $false; stage = 'preflight'; missing = $missing; testsRun = $false } | ConvertTo-Json
  exit 2
}
# Explicit local engine: never follow a saved context or a remote DOCKER_HOST.
$engine = 'npipe:////./pipe/docker_engine'
if ($Phase -eq 'Check') {
  & $docker.Source --host $engine info --format '{{.OSType}}'
  exit $LASTEXITCODE
}
if (-not $OutputDirectory) { throw 'Provide a new evidence directory outside the checkout for Prepare, then reuse it for Test.' }
$proof = [IO.Path]::GetFullPath($OutputDirectory)
if ($proof.StartsWith($root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or $proof -eq $root) {
  throw 'Evidence must live outside the checkout.'
}
$null = New-Item -ItemType Directory -Path $proof -Force
function Quote([string]$value) { "'" + $value.Replace("'", "''") + "'" }
if (-not $Scheduled) {
  # Exactly one scheduler admission; the admitted child performs no further admission.
  $inner = '& ' + (Quote $PSCommandPath) + ' -Scheduled -Phase ' + $Phase +
    ' -OutputDirectory ' + (Quote $proof) + ' -Scheduler ' + (Quote $Scheduler)
  $command = 'pwsh -NoProfile -Command ' + '"' + $inner.Replace('"', '`"') + '"'
  & $Scheduler -WorkingDirectory $root -Command $command
  $code = $LASTEXITCODE
  [IO.File]::WriteAllText((Join-Path $proof ($Phase.ToLower() + '.scheduler.exit')), "$code`n")
  exit $code
}
Push-Location $root
$config = Join-Path ([IO.Path]::GetTempPath()) ('startups-docker-config-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $config
# No Docker login, host user profile, env-file, credential forwarding or secret mounts.
$baseArgs = @('--config', $config, '--host', $engine)
$receiptPath = Join-Path $proof 'prepared.json'
function Candidate {
  $head = & git rev-parse HEAD
  if ($LASTEXITCODE) { throw 'Cannot read source base' }
  $changes = @(& git diff --binary HEAD)
  if ($LASTEXITCODE) { throw 'Cannot read source diff' }
  $newFiles = @(& git ls-files --others --exclude-standard)
  if ($LASTEXITCODE) { throw 'Cannot enumerate draft files' }
  $hashes = @($newFiles | Sort-Object | ForEach-Object { $_ + ':' + (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash })
  $bytes = [Text.Encoding]::UTF8.GetBytes((@($head) + $changes + $hashes) -join "`n")
  [pscustomobject]@{ base = "$head"; source = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) }
}
try {
  $identity = Candidate
  if ($Phase -eq 'Prepare') {
    if (Test-Path -LiteralPath $receiptPath) { throw 'Use a new directory; preserve the previous prepared receipt.' }
    $tag = 'mycellios/startups-fixture:local-' + [guid]::NewGuid().ToString('N')
    & $docker.Source @baseArgs build --file src/agent/infra/sandboxes/startups/Dockerfile --tag $tag .
    $code = $LASTEXITCODE
    if ($code) { exit $code }
    $imageId = & $docker.Source @baseArgs image inspect --format '{{.Id}}' $tag
    if ($LASTEXITCODE -or $imageId -notmatch '^sha256:[a-f0-9]{64}$') { throw 'No immutable image identity' }
    $after = Candidate
    if ($after.source -ne $identity.source) { throw 'Source changed during preparation; image is unqualified.' }
    @{ image = $imageId; base = $identity.base; source = $identity.source; testsRun = $false } |
      ConvertTo-Json | Set-Content -LiteralPath $receiptPath -Encoding utf8
    exit 0
  }
  $prepared = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
  if ($prepared.image -notmatch '^sha256:[a-f0-9]{64}$' -or $prepared.source -ne $identity.source) { throw 'Prepared image/source mismatch; prepare a new candidate.' }
  $runProof = Join-Path $proof ('test-' + [guid]::NewGuid().ToString('N'))
  $null = New-Item -ItemType Directory -Path $runProof
  $name = 'startups-offline-' + [guid]::NewGuid().ToString('N')
  # Both PostgreSQL and the test process are INSIDE this namespace. No Docker socket.
  & $docker.Source @baseArgs run --rm --pull never --name $name --network none --read-only --cap-drop ALL `
    --security-opt no-new-privileges --pids-limit 256 --memory 2g --cpus 2 `
    --tmpfs '/tmp:rw,nosuid,nodev,size=768m' `
    --mount "type=bind,source=$runProof,target=/proof" $prepared.image
  $code = $LASTEXITCODE
  [IO.File]::WriteAllText((Join-Path $runProof 'container.exit'), "$code`n")
  if ($code -eq 0) {
    $result = Get-Content -LiteralPath (Join-Path $runProof 'result.json') -Raw | ConvertFrom-Json
    if (-not $result.passed -or $result.startups -ne 20 -or $result.contacts -ne 0) { throw 'Missing successful 20-case receipt' }
  }
  exit $code
} finally {
  Pop-Location
  # This exact directory was freshly created by this process; never remove user state.
  Remove-Item -LiteralPath $config -Recurse -Force
}
