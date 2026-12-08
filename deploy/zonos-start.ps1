# Launch from a staged speech worker release on an enrolled Windows node.
# The operator supplies zonos-launcher.json and the committed reservation config.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$launch = Get-Content -LiteralPath (Join-Path $root 'zonos-launcher.json') -Raw | ConvertFrom-Json
$gpu = Get-Content -LiteralPath $launch.gpuConfig -Raw | ConvertFrom-Json
$entry = Join-Path $launch.workerRelease 'dist/worker/zonos-gpu-main.js'
foreach ($name in @('zonos_engine.py', 'replica_gpu_guard.py', 'kokoro_engine.py')) {
    $expected = $launch.sources.$name
    $actual = (Get-FileHash -LiteralPath (Join-Path $root $name) -Algorithm SHA256).Hash
    if (!$expected -or $actual -ne $expected) { throw "Speech source pin mismatch: $name" }
}
if (!$launch.workerSha256 -or (Get-FileHash -LiteralPath $entry).Hash -ne $launch.workerSha256) {
    throw 'ZONOS worker entry pin mismatch'
}
if (Get-NetTCPConnection -LocalPort $gpu.port -State Listen -ErrorAction SilentlyContinue) {
    throw 'ZONOS loopback port is already in use'
}

$logs = Join-Path $root 'Logs'
[void][IO.Directory]::CreateDirectory($logs)
$env:MYCELLIOS_ZONOS_GPU_CONFIG = $launch.gpuConfig
$env:GPU_MESH_WORKER_CONFIG = $launch.workerConfig
$env:MYCELLIOS_WORKER_CREDENTIAL_PATH = $launch.credentialPath
$env:MYCELLIOS_WORKER_ENROLLMENT_PATH = $launch.enrollmentPath
$env:PYTHONPATH = @($launch.pythonPath) -join ';'
$env:PYTHONNOUSERSITE = '1'
$env:TIKTOKEN_CACHE_DIR = $launch.tiktokenCache
$engine = $null
$worker = $null
try {
    $args = @('-u', 'zonos_engine.py', ('"{0}"' -f $launch.gpuConfig))
    $engine = Start-Process -FilePath $launch.python -ArgumentList $args -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs 'runtime.stdout.log') -RedirectStandardError (Join-Path $logs 'runtime.stderr.log')
    $deadline = [DateTime]::UtcNow.AddMinutes(3)
    $ready = $false
    while (!$engine.HasExited -and [DateTime]::UtcNow -lt $deadline) {
        try {
            $health = Invoke-RestMethod ("http://127.0.0.1:{0}/health" -f $gpu.port) -TimeoutSec 5
            $ready = $health.status -eq 'ready' -and $health.runtime -eq 'mycellios-zonos/1' -and $health.artifact_identity -eq $gpu.modelDigest
        } catch {}
        if ($ready) { break }
        Start-Sleep -Seconds 2
    }
    if (!$ready) { throw 'ZONOS did not preload under its GPU reservation' }
    $worker = Start-Process -FilePath $launch.node -ArgumentList ('"{0}"' -f $entry) -WorkingDirectory $launch.workerRelease -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs 'worker.stdout.log') -RedirectStandardError (Join-Path $logs 'worker.stderr.log')
    while (!$engine.HasExited -and !$worker.HasExited) { Start-Sleep -Seconds 2 }
    throw 'ZONOS runtime or worker exited'
} finally {
    foreach ($child in @($worker, $engine)) {
        if ($child -and !$child.HasExited) {
            & taskkill.exe /PID $child.Id /T /F | Out-Null
        }
        if ($child) { $child.Dispose() }
    }
}
