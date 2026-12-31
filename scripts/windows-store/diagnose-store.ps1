# Evidence for a failed qualification. The app does not keep the local server's output, so this
# runs the installed server again, inside the package, and records what it says.
param(
  [Parameter(Mandatory)]$Package,
  [Parameter(Mandatory)][string]$ApplicationId,
  [string[]]$DataDirectories,
  [Parameter(Mandatory)][string]$Out
)
$ErrorActionPreference = 'Continue'
$install = $Package.InstallLocation
New-Item -ItemType Directory -Force $Out | Out-Null

function Write-Evidence([string]$Name, $Content) {
  $text = $Content | Out-String -Width 400
  Set-Content -LiteralPath (Join-Path $Out $Name) -Value $text -Encoding utf8
  Write-Host "===== $Name"
  Write-Host $text
}

function Get-InstalledProcesses {
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase) }
}

Write-Evidence 'processes.txt' (Get-InstalledProcesses | Format-List ProcessId, ParentProcessId, CommandLine)

# Names and sizes only: the data folder also holds throwaway credentials, which are never copied.
$index = 0
foreach ($data in $DataDirectories | Where-Object { $_ -and (Test-Path -LiteralPath $_) }) {
  $index++
  $entries = Get-ChildItem -LiteralPath $data -Recurse -Depth 2 -Force -ErrorAction SilentlyContinue |
    ForEach-Object { '{0,12} {1}' -f $_.Length, $_.FullName.Substring($data.Length) }
  Write-Evidence "data-$index.txt" (@($data) + $entries)
  foreach ($log in Get-ChildItem -LiteralPath $data -Recurse -Depth 3 -Filter *.log -File -ErrorAction SilentlyContinue) {
    Write-Evidence "data-$index-$($log.Name)" (Get-Content -LiteralPath $log.FullName -Tail 60)
  }
}

function Stop-Installed {
  Get-InstalledProcesses | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 3
}

function Test-InstalledServer([string]$Label, [string]$Preload) {
  # Outside AppData so the log is not redirected; data under the user's Temp, as PostgreSQL needs.
  $log = Join-Path $env:RUNNER_TEMP "mycellios-store-probe-$Label.log"
  $root = Join-Path $env:LOCALAPPDATA "Temp\mycellios-store-probe-$Label"
  Remove-Item -Recurse -Force -LiteralPath $root, $log -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()
  $config = Join-Path $root 'server.json'
  @{ dataDir = (Join-Path $root 'data'); webRoot = "$install\app\resources\web"
     migrationsRoot = "$install\app\resources\local-server"; port = $port; token = ('0' * 64); build = 'probe' } |
    ConvertTo-Json | Set-Content -LiteralPath $config -Encoding ascii
  $require = ''
  if ($Preload) {
    $shim = Join-Path $root 'preload.cjs'
    Set-Content -LiteralPath $shim -Value $Preload -Encoding ascii
    $require = "--require `"$shim`""
  }
  $command = Join-Path $root 'run.cmd'
  @(
    '@echo off'
    'set ELECTRON_RUN_AS_NODE=1'
    'set NODE_ENV=production'
    'set MYCELLIOS_LOCAL_SERVER_DIAGNOSTICS=1'
    "set MYCELLIOS_LOCAL_SERVER_CONFIG=$config"
    "`"$install\app\Mycellios Desktop.exe`" $require `"$install\app\resources\local-server\compact-server-entry.cjs`" > `"$log`" 2>&1"
    "echo exit %errorlevel% >> `"$log`""
  ) | Set-Content -LiteralPath $command -Encoding ascii

  $context = 'inside the package'
  try {
    Invoke-CommandInDesktopPackage -PackageFamilyName $Package.PackageFamilyName -AppId $ApplicationId `
      -Command $env:ComSpec -Args "/d /c `"$command`"" -ErrorAction Stop
  } catch {
    $context = "outside the package ($($_.Exception.Message))"
    Start-Process -FilePath $env:ComSpec -ArgumentList "/d /c `"$command`"" -WindowStyle Hidden
  }

  $ready = $false
  $deadline = (Get-Date).AddSeconds(150)
  while ((Get-Date) -lt $deadline -and -not $ready) {
    Start-Sleep -Seconds 3
    try {
      Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$port/ready" | Out-Null
      $ready = $true
    } catch {
      if ((Test-Path -LiteralPath $log) -and (Select-String -LiteralPath $log -Pattern '^exit ' -Quiet)) { break }
    }
  }

  # The resolver heartbeat would bury the error.
  $lines = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue)
  $shown = @($lines | Where-Object { $_ -notmatch 'compactResolution' } | Select-Object -Last 120)
  $shown += @($lines | Where-Object { $_ -match 'compactResolution' } | Select-Object -Last 1)
  Write-Evidence "server-$Label.log" (@("run $context; ready=$ready") + $shown)
  $database = Join-Path $root 'data\postgres\server.log'
  if (Test-Path -LiteralPath $database) { Write-Evidence "server-$Label-postgres.log" (Get-Content -LiteralPath $database -Tail 60) }
  Stop-Installed
  Remove-Item -Recurse -Force -LiteralPath $root -ErrorAction SilentlyContinue
  return $ready
}

Stop-Installed
if (-not (Test-InstalledServer 'as-shipped' '')) {
  # Tells a refused write into the read-only install apart from anything that would fail after it.
  $tolerant = @'
const fs = require('node:fs/promises');
const chmod = fs.chmod;
fs.chmod = async (file, mode) => {
  try { await chmod(file, mode); }
  catch (error) {
    console.error('chmod refused', error.code, file);
    if (!['EPERM', 'EACCES', 'EROFS'].includes(error.code)) throw error;
  }
};
'@
  Test-InstalledServer 'tolerating-chmod' $tolerant | Out-Null
}
