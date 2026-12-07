# The Nano replica has its own service, enrollment state, reservation and private proof.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$root=$PSScriptRoot
$cfg=Get-Content -LiteralPath (Join-Path $root 'gpu-config.json') -Raw | ConvertFrom-Json
$proof=Get-Content -LiteralPath (Join-Path $root 'private-qualification.json') -Raw | ConvertFrom-Json
$entry=Join-Path $root 'Runtime\dist\worker\transcription-main.js'
$runtime=Join-Path $root 'python'
if ($cfg.modelId -ne 'mycellios-cohere-transcribe-2-nano' -or $cfg.memoryMiB -ne 2048 -or
    $proof.reservationId -ne $cfg.qualificationReservationId -or !$proof.reservationId -or
    $proof.sourceSha256 -ne $cfg.gpuCoreSourceSha256 -or $proof.artifactsSha256 -ne $cfg.artifactsSha256 -or
    $proof.modelDigest -ne $cfg.modelDigest -or $proof.nodeId -ne $cfg.nodeId -or $proof.device -ne $cfg.deviceName -or
    $proof.backend -ne 'cuda' -or $proof.precision -ne 'q8_0' -or $proof.tf32 -ne $false -or
    @($proof.rows).Count -ne 6 -or @($proof.rows | Where-Object { !$_.expectedPhraseMatched }).Count -ne 0) {
    throw 'Nano private qualification missing or different'
}
foreach ($language in @('en','es')) {
    $rows=@($proof.rows | Where-Object language -eq $language)
    if ($rows.Count -ne 3 -or @($rows | Where-Object requestedLanguage -eq 'auto').Count -ne 1 -or
        @($rows | Where-Object requestedLanguage -eq $language).Count -ne 2) { throw 'Nano bilingual qualification cases differ' }
}
if ((Get-FileHash -LiteralPath $entry).Hash.ToLowerInvariant() -ne $cfg.workerEntrySha256) {
    throw 'Nano worker build changed'
}
foreach ($inputFile in @(@{name='nano_transcription_service.py';hash=$cfg.gpuCoreSourceSha256},
                         @{name='replica_gpu_guard.py';hash=$cfg.guardSourceSha256})) {
    if ((Get-FileHash -LiteralPath (Join-Path $runtime $inputFile.name)).Hash.ToLowerInvariant() -ne $inputFile.hash) {
        throw 'Nano service source changed'
    }
}
if (Get-NetTCPConnection -LocalPort 8896 -State Listen -ErrorAction SilentlyContinue) { throw 'Nano loopback port is already in use' }
New-Item -ItemType Directory -Force -Path (Join-Path $root 'Logs'),(Join-Path $root 'State') | Out-Null
$env:PYTHONNOUSERSITE='1'
$env:HF_HUB_OFFLINE='1'
$env:TIKTOKEN_CACHE_DIR='C:\ProgramData\Mycellios\Kokoro\Cache\tiktoken'
$env:MYCELLIOS_TRANSCRIPTION_GPU_CONFIG=Join-Path $root 'gpu-config.json'
$env:MYCELLIOS_NANO_ASSETS=Join-Path $root 'model'
$env:MYCELLIOS_NANO_BINARIES=Join-Path $root 'cuda126'
$env:GPU_MESH_WORKER_CONFIG=Join-Path $root 'worker.json'
$env:MYCELLIOS_WORKER_CREDENTIAL_PATH=Join-Path $root 'State\admission.json'
$engine=$null
$worker=$null
try {
    $engineEntry=Join-Path $runtime 'nano_transcription_service.py'
    $engineOptions=@{ArgumentList=@('-u',('"' + $engineEntry + '"')); WorkingDirectory=$runtime;
        WindowStyle='Hidden'; PassThru=$true; RedirectStandardOutput='NUL';
        RedirectStandardError=(Join-Path $root 'Logs\engine.stderr.log')}
    $engine=Start-Process -FilePath 'C:\ProgramData\Mycellios\mcg\cuda\python.exe' @engineOptions
    while (!$engine.HasExited -and (!$worker -or !$worker.HasExited)) {
        if (!$worker) {
            $health=$null
            try { $health=Invoke-RestMethod 'http://127.0.0.1:8896/health' -TimeoutSec 5 } catch {}
            if ($health.status -eq 'ready' -and $health.model -eq $cfg.modelId -and $health.artifact_identity -eq $cfg.modelDigest) {
                $workerOptions=@{ArgumentList=@('--max-old-space-size=256',('"' + $entry + '"')); WorkingDirectory=(Join-Path $root 'Runtime');
                    WindowStyle='Hidden'; PassThru=$true; RedirectStandardOutput=(Join-Path $root 'Logs\worker.stdout.log');
                    RedirectStandardError=(Join-Path $root 'Logs\worker.stderr.log')}
                $worker=Start-Process -FilePath 'C:\Program Files\Mycellios\bin\node.exe' @workerOptions
            }
        }
        Start-Sleep -Seconds 2
    }
    throw 'Nano service or worker exited'
} finally {
    foreach ($process in @($worker,$engine)) {
        if ($process -and !$process.HasExited) { & taskkill.exe /PID $process.Id /T /F | Out-Null }
    }
}
