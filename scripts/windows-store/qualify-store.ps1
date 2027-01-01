# Installs a test-signed COPY of the Store package on a disposable Windows runner, starts the app
# with its bundled local server and removes everything again. The upload package is never signed.
param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This installs certificates and packages: run it only on a disposable CI runner' }

$Directory = (Resolve-Path -LiteralPath $Directory).Path
$receipt = Get-Content -Raw (Join-Path $Directory 'store-receipt.json') | ConvertFrom-Json
$upload = Join-Path $Directory $receipt.fileName
if ((Get-FileHash $upload).Hash.ToLowerInvariant() -ne $receipt.sha256) { throw 'Package differs from its receipt' }
if ((Get-AuthenticodeSignature $upload).SignerCertificate) { throw 'The upload package must stay unsigned' }
# The identity carries the account holder's name, so it is read from the package and never written out.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($upload)
try {
  $reader = [IO.StreamReader]::new($archive.GetEntry('AppxManifest.xml').Open())
  [xml]$manifest = $reader.ReadToEnd()
  $reader.Dispose()
} finally { $archive.Dispose() }
$identityName = $manifest.Package.Identity.Name
$privateNames = @($identityName, $manifest.Package.Properties.PublisherDisplayName) | Where-Object { $_ -and $_ -ne $receipt.displayName }
function Hide-Identity([string]$Text) {
  foreach ($name in $privateNames) { $Text = $Text.Replace($name, '***') }
  $Text
}
if (Get-AppxPackage -Name $identityName) { throw 'A package with this identity is already installed' }
$installerData = Join-Path $env:APPDATA 'Mycellios Agent'
$storeData = Join-Path $env:APPDATA 'Mycellios Store'
if ((Test-Path -LiteralPath $installerData) -or (Test-Path -LiteralPath $storeData)) {
  throw 'This machine already has Mycellios data; use a clean runner'
}
function Get-Fingerprint([string]$Root) {
  (Get-ChildItem -LiteralPath $Root -Recurse -Force | Sort-Object FullName | ForEach-Object {
    if ($_.PSIsContainer) { $_.FullName } else { "$($_.FullName) $((Get-FileHash -LiteralPath $_.FullName).Hash)" }
  }) -join "`n"
}

$work = Join-Path $env:RUNNER_TEMP "mycellios-store-$([guid]::NewGuid())"
New-Item -ItemType Directory -Force $work | Out-Null
$copy = Join-Path $work 'qualification.msix'
Copy-Item -LiteralPath $upload -Destination $copy
$certificate = $null
$package = $null

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IApplicationActivationManager {
  [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
    [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
}
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
public class ApplicationActivationManager {}
public static class PackagedApp {
  public static uint Start(string appUserModelId) {
    var manager = (IApplicationActivationManager)new ApplicationActivationManager();
    uint processId;
    Marshal.ThrowExceptionForHR(manager.ActivateApplication(appUserModelId, null, 0, out processId));
    return processId;
  }
}
'@

# Everything running from the install directory or from the PostgreSQL copy outside it.
function Get-PackageProcesses {
  $roots = @("$($package.InstallLocation)\", "$postgresCopy\")
  Get-CimInstance Win32_Process | Where-Object {
    $path = $_.ExecutablePath
    $path -and @($roots | Where-Object { $path.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count
  } | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
}

function Stop-PackageProcesses {
  $deadline = (Get-Date).AddSeconds(30)
  do {
    Get-PackageProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
    $left = @(Get-PackageProcesses)
  } while ($left.Count -and (Get-Date) -lt $deadline)
  if ($left.Count) { throw "Processes survived: $(($left.ProcessName | Sort-Object) -join ', ')" }
}

try {
  $certificate = New-SelfSignedCertificate -Type Custom -Subject $receipt.publisher -KeyUsage DigitalSignature `
    -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddDays(1) `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  Export-Certificate -Cert $certificate -FilePath (Join-Path $work 'qualification.cer') | Out-Null
  Import-Certificate -FilePath (Join-Path $work 'qualification.cer') -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null
  $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
  if (-not $signtool) { throw 'signtool.exe is missing from the Windows SDK' }
  & $signtool.FullName sign /fd SHA256 /sha1 $certificate.Thumbprint $copy
  if ($LASTEXITCODE) { throw 'Test signing failed' }

  Add-AppxPackage -Path $copy
  $package = Get-AppxPackage -Name $identityName
  if (-not $package) { throw 'The package did not install' }
  # Set before anything else can fail: the process filters below depend on it.
  $localCache = Join-Path $env:LOCALAPPDATA "Packages\$($package.PackageFamilyName)\LocalCache"
  $postgresCopy = Join-Path $localCache 'pg'
  if ($package.Version -ne $receipt.packageVersion -or $package.Publisher -ne $receipt.publisher) {
    throw "Unexpected installed version or publisher: $($package.Version) $($package.Publisher)"
  }

  # Stands for the data of an installer version on the same PC. The Store app must neither use
  # nor change it: its setup points at a server that does not exist, so reading it fails startup.
  New-Item -ItemType Directory -Force (Join-Path $installerData 'local-data\postgres') | Out-Null
  '{"mode":"existing","serverUrl":"http://127.0.0.1:9"}' | Set-Content -LiteralPath (Join-Path $installerData 'setup.json') -Encoding ascii
  '18' | Set-Content -LiteralPath (Join-Path $installerData 'local-data\postgres\PG_VERSION') -Encoding ascii
  $installerFingerprint = Get-Fingerprint $installerData

  # A saved "this PC" setup makes the real app start its bundled local server at launch,
  # from the read-only install directory. 45173 is the Desktop's default local address.
  # It is saved in the package's private AppData, so the app runs like a first Store install:
  # Windows redirects what a packaged app writes under AppData to that folder.
  $privateData = Join-Path $localCache 'Roaming\Mycellios Store'
  New-Item -ItemType Directory -Force $privateData | Out-Null
  '{"mode":"new","serverUrl":"http://127.0.0.1:45173"}' | Set-Content -LiteralPath (Join-Path $privateData 'setup.json') -Encoding ascii

  $processId = [PackagedApp]::Start("$($package.PackageFamilyName)!$($receipt.applicationId)")
  $window = $false
  $server = $null
  $deadline = (Get-Date).AddMinutes(5)
  while ((Get-Date) -lt $deadline -and -not ($window -and $server)) {
    Start-Sleep -Seconds 3
    if (-not (Get-Process -Id $processId -ErrorAction SilentlyContinue)) { throw 'The app exited during startup' }
    if (Get-PackageProcesses | Where-Object { $_.MainWindowHandle -ne 0 }) { $window = $true }
    $url = 'http://127.0.0.1:45173'
    foreach ($data in $privateData, $storeData) {
      $saved = Join-Path $data 'stack\.desktop-web-url'
      if (Test-Path -LiteralPath $saved) { $url = (Get-Content -Raw -LiteralPath $saved).Trim(); break }
    }
    try {
      Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "$url/ready" | Out-Null
      $page = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 $url
      if ($page.Content -match '<html') { $server = $url }
    } catch {
      # Not listening yet.
    }
  }
  if (-not $window) { throw 'The app never showed a window' }
  if (-not $server) { throw 'The bundled local server did not become ready inside the package' }
  $redirected = Test-Path -LiteralPath (Join-Path $privateData 'local-data')
  if (-not $redirected -and -not (Test-Path -LiteralPath (Join-Path $storeData 'local-data'))) {
    throw 'Local server data was not found'
  }

  if (-not (Get-PackageProcesses | Where-Object { $_.ProcessName -eq 'postgres' })) {
    throw 'PostgreSQL is not running from the package'
  }
  Stop-PackageProcesses
  # Changes to existing files would land here; new files would land in the package folder.
  if ((Get-Fingerprint $installerData) -ne $installerFingerprint) { throw 'The Store app changed the installer data' }
  if (Test-Path -LiteralPath (Join-Path $localCache 'Roaming\Mycellios Agent')) { throw 'The Store app wrote into the installer data folder' }
  Remove-AppxPackage -Package $package.PackageFullName
  if (Get-AppxPackage -Name $identityName) { throw 'The package did not uninstall' }
  if (@(Get-PackageProcesses).Count) { throw 'A package process survived the uninstall' }
  $deadline = (Get-Date).AddSeconds(30)
  while ((Test-Path -LiteralPath $localCache) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
  if (Test-Path -LiteralPath $localCache) { throw 'The uninstall left the package data behind' }

  @{ passed = $true; version = $receipt.version; revision = $receipt.revision; sha256 = $receipt.sha256
     installed = $true; window = $true; localServer = $true
     dataRedirected = $redirected; installerDataUntouched = $true; uninstalled = $true } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Directory 'store-qualification.json')
  Get-Content -Raw (Join-Path $Directory 'store-qualification.json')
} catch {
  if ($package) {
    Get-PackageProcesses | Format-Table Id, ProcessName, MainWindowHandle | Out-String | ForEach-Object { Write-Host (Hide-Identity $_) }
    try {
      & (Join-Path $PSScriptRoot 'diagnose-store.ps1') -Package $package -ApplicationId $receipt.applicationId `
        -DataDirectories $installerData, $storeData, $privateData -Out (Join-Path $Directory 'diagnostics')
    } catch {
      Write-Host "Diagnostics failed: $_"
    }
  }
  Get-WinEvent -LogName 'Microsoft-Windows-AppXDeploymentServer/Operational' -MaxEvents 200 -ErrorAction SilentlyContinue |
    Where-Object { $_.LevelDisplayName -ne 'Information' -and $_.Message -match [regex]::Escape($identityName) } |
    Select-Object -First 10 | Format-List TimeCreated, Message | Out-String | ForEach-Object { Write-Host (Hide-Identity $_) }
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000, 1001 } -MaxEvents 5 -ErrorAction SilentlyContinue |
    Format-List TimeCreated, Message | Out-String | ForEach-Object { Write-Host (Hide-Identity $_) }
  throw (Hide-Identity "$_`n$($_.InvocationInfo.PositionMessage)")
} finally {
  if ($package) {
    try { Stop-PackageProcesses } catch { Write-Host (Hide-Identity "$_") }
    Get-AppxPackage -Name $identityName | Remove-AppxPackage -ErrorAction SilentlyContinue
  }
  Remove-Item -Recurse -Force -LiteralPath $installerData, $storeData -ErrorAction SilentlyContinue
  if ($certificate) {
    Remove-Item -Force "Cert:\LocalMachine\TrustedPeople\$($certificate.Thumbprint)" -ErrorAction SilentlyContinue
    Remove-Item -Force "Cert:\CurrentUser\My\$($certificate.Thumbprint)" -ErrorAction SilentlyContinue
  }
  Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue
}
