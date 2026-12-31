# Store and Start tiles from the Desktop icon; electron-builder's samples would fail certification.
param(
  [Parameter(Mandatory)][string]$Source,
  [Parameter(Mandatory)][string]$Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $Out | Out-Null
$icon = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $Source).Path)

function Write-Logo([string]$Name, [int]$Width, [int]$Height) {
  $bitmap = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $side = [Math]::Min($Width, $Height)
    $graphics.DrawImage($icon, [int](($Width - $side) / 2), [int](($Height - $side) / 2), $side, $side)
    $bitmap.Save((Join-Path $Out $Name), [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}

try {
  Write-Logo 'StoreLogo.png' 50 50
  Write-Logo 'Square44x44Logo.png' 44 44
  Write-Logo 'Square150x150Logo.png' 150 150
  Write-Logo 'Wide310x150Logo.png' 310 150
  # Without unplated sizes the taskbar draws the icon on a coloured plate.
  foreach ($size in 24, 32, 48, 256) {
    Write-Logo "Square44x44Logo.targetsize-$($size)_altform-unplated.png" $size $size
  }
} finally {
  $icon.Dispose()
}
